// SPDX-License-Identifier: Apache-2.0
// 在上游 wasm_simd 内复用相同的乘加与归约顺序，并提供预展开缩放、双/四面板核与 DenseF32 GEMM。
#[inline(always)]
unsafe fn store_half(x: v128, dst: *mut u16) {
    let a = v128_and(x, u32x4_splat(0x7fffffff));
    // 非正规数、上溢和非有限值保留上游标量舍入规则。
    if v128_any_true(u32x4_ge(
        i32x4_sub(a, u32x4_splat(113 << 23)),
        u32x4_splat((142 - 113) << 23),
    )) {
        let values: [f32; 4] = core::mem::transmute(x);
        for i in 0..4 {
            *dst.add(i) = super::f32_to_f16(values[i]);
        }
        return;
    }
    let sign = v128_and(u32x4_shr(x, 16), u32x4_splat(0x8000));
    let odd = v128_and(u32x4_shr(a, 13), i32x4_splat(1));
    let rounded = i32x4_add(i32x4_add(a, odd), i32x4_splat(4095 - (112 << 23)));
    let h = v128_or(sign, u32x4_shr(rounded, 13));
    v128_store64_lane::<0>(u16x8_narrow_i32x4(h, h), dst.cast());
}

pub fn pack(src: &[f32], dst: &mut [u16]) {
    assert_eq!(src.len(), dst.len());
    let n = src.len() / 4 * 4;
    for i in (0..n).step_by(4) {
        unsafe {
            store_half(
                v128_load(src.as_ptr().add(i).cast()),
                dst.as_mut_ptr().add(i),
            );
        }
    }
    for i in n..src.len() {
        dst[i] = super::f32_to_f16(src[i]);
    }
}

pub enum Rope<'a> {
    InPlace(&'a mut [f32]),
    Half(&'a [f32], &'a mut [u16]),
}

#[inline(always)]
pub fn rope(mut io: Rope<'_>, weight: Option<&[f32]>, inv: f32, cos: &[f32], sin: &[f32]) {
    assert!(cos.len() >= 32 && sin.len() >= 32 && weight.is_none_or(|w| w.len() >= 64));
    let src = match &mut io {
        Rope::Half(head, dst) => {
            assert!(head.len() == 64 && dst.len() >= 64);
            head.as_ptr()
        }
        Rope::InPlace(inplace) => {
            assert_eq!(inplace.len(), 64);
            inplace.as_mut_ptr().cast_const()
        }
    };
    unsafe {
        for i in (0..32).step_by(4) {
            let norm = |j: usize| {
                let x = v128_load(src.add(j).cast());
                match weight {
                    Some(w) => f32x4_mul(
                        f32x4_mul(x, f32x4_splat(inv)),
                        v128_load(w.as_ptr().add(j).cast()),
                    ),
                    None => x,
                }
            };
            let (x, y) = (norm(i), norm(i + 32));
            let c = v128_load(cos.as_ptr().add(i).cast());
            let s = v128_load(sin.as_ptr().add(i).cast());
            let lo = f32x4_sub(f32x4_mul(x, c), f32x4_mul(y, s));
            let hi = f32x4_add(f32x4_mul(y, c), f32x4_mul(x, s));
            if let Rope::Half(_, dst) = &mut io {
                store_half(lo, dst.as_mut_ptr().add(i));
                store_half(hi, dst.as_mut_ptr().add(i + 32));
            } else {
                v128_store(src.cast_mut().add(i).cast(), lo);
                v128_store(src.cast_mut().add(i + 32).cast(), hi);
            }
        }
    }
}

// 同一 KV 头只解包一次。尾部 1–3 个位置沿用 dot_f32_f16 的双累加器。
pub fn shared_attention<const N: usize>(
    q: [&[f32]; N],
    k: &[u16],
    v: &[u16],
    len: usize,
    scale: f32,
    out: [&mut [f32]; N],
) {
    assert!(len <= 512 && k.len() >= len * 64 && v.len() >= len * 64);
    let mut scores = [[0f32; 512]; N];
    for h in 0..N {
        assert!(q[h].len() == 64 && out[h].len() >= 64);
        out[h].fill(0.);
    }
    let n = len / 4 * 4;
    unsafe {
        for t in 0..n {
            let mut acc = [f32x4_splat(0.); N];
            for j in (0..64).step_by(4) {
                let key = f16x4_to_f32x4(k.as_ptr().add(t * 64 + j));
                for h in 0..N {
                    acc[h] = fmadd(v128_load(q[h].as_ptr().add(j).cast()), key, acc[h]);
                }
            }
            for h in 0..N {
                scores[h][t] = hsum(acc[h]) * scale;
            }
        }
        for h in 0..N {
            for t in n..len {
                scores[h][t] = dot_f32_f16(q[h], &k[t * 64..t * 64 + 64]) * scale;
            }
            super::softmax_inplace(&mut scores[h][..len]);
        }
        for t in 0..len {
            let weights: [v128; N] = core::array::from_fn(|h| {
                f32x4_splat(if scores[h][t] < 2.9802322e-8 {
                    0.
                } else {
                    scores[h][t]
                })
            });
            for j in (0..64).step_by(4) {
                let value = f16x4_to_f32x4(v.as_ptr().add(t * 64 + j));
                for h in 0..N {
                    let p = out[h].as_mut_ptr().add(j).cast();
                    v128_store(p, fmadd(value, weights[h], v128_load(p)));
                }
            }
        }
    }
}

/// 预展开权重 DenseF32 GEMM（消除软件 FP16 -> FP32 转换，4 输出列并行累加）。
pub unsafe fn dense_f32_gemm(
    a: *const f32,
    w: *const f32,
    m: usize,
    n: usize,
    k: usize,
    out: *mut f32,
) {
    let k4 = k / 4 * 4;
    for r in 0..m {
        let ar = a.add(r * k);
        let or = out.add(r * n);
        let mut j = 0usize;
        while j + 4 <= n {
            let w0 = w.add(j * k);
            let w1 = w.add((j + 1) * k);
            let w2 = w.add((j + 2) * k);
            let w3 = w.add((j + 3) * k);
            let (mut s0, mut s1, mut s2, mut s3) = (
                f32x4_splat(0.0),
                f32x4_splat(0.0),
                f32x4_splat(0.0),
                f32x4_splat(0.0),
            );
            let mut i = 0usize;
            while i < k4 {
                let av = v128_load(ar.add(i) as *const v128);
                s0 = fmadd(av, v128_load(w0.add(i) as *const v128), s0);
                s1 = fmadd(av, v128_load(w1.add(i) as *const v128), s1);
                s2 = fmadd(av, v128_load(w2.add(i) as *const v128), s2);
                s3 = fmadd(av, v128_load(w3.add(i) as *const v128), s3);
                i += 4;
            }
            let (mut d0, mut d1, mut d2, mut d3) = (hsum(s0), hsum(s1), hsum(s2), hsum(s3));
            while i < k {
                let x = *ar.add(i);
                d0 += x * *w0.add(i);
                d1 += x * *w1.add(i);
                d2 += x * *w2.add(i);
                d3 += x * *w3.add(i);
                i += 1;
            }
            *or.add(j) = d0;
            *or.add(j + 1) = d1;
            *or.add(j + 2) = d2;
            *or.add(j + 3) = d3;
            j += 4;
        }
        while j < n {
            let w0 = w.add(j * k);
            let mut s0 = f32x4_splat(0.0);
            let mut i = 0usize;
            while i < k4 {
                s0 = fmadd(
                    v128_load(ar.add(i) as *const v128),
                    v128_load(w0.add(i) as *const v128),
                    s0,
                );
                i += 4;
            }
            let mut d0 = hsum(s0);
            while i < k {
                d0 += *ar.add(i) * *w0.add(i);
                i += 1;
            }
            *or.add(j) = d0;
            j += 1;
        }
    }
}

/// 预展开 `sw_f32` 版 Quant4/Quant3 单面板核（relaxed-simd）。
#[cfg(target_feature = "relaxed-simd")]
#[allow(clippy::too_many_arguments)]
pub unsafe fn panel4_f32_relaxed(
    q: *const i8,
    sa: *const f32,
    asum: *const i32,
    rows: usize,
    w: *const u8,
    sw: *const f32,
    k: usize,
    ng: usize,
    g: usize,
    out: *mut f32,
    stride: usize,
) {
    let m0f = i8x16_splat(0x0F);
    let mut r = 0usize;
    while r + 4 <= rows {
        let (qp0, qp1, qp2, qp3) = (q.add(r * k), q.add((r + 1) * k), q.add((r + 2) * k), q.add((r + 3) * k));
        let (sap0, sap1, sap2, sap3) = (sa.add(r * ng), sa.add((r + 1) * ng), sa.add((r + 2) * ng), sa.add((r + 3) * ng));
        let (ap0, ap1, ap2, ap3) = (asum.add(r * ng), asum.add((r + 1) * ng), asum.add((r + 2) * ng), asum.add((r + 3) * ng));
        let (mut f00, mut f01) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f10, mut f11) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f20, mut f21) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f30, mut f31) = (f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d10, mut d11) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d20, mut d21) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d30, mut d31) = (i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let wp = w.add(kk * 4);
                let v0 = v128_load(wp as *const v128);
                let w0l = v128_and(v0, m0f);
                let w0h = u8x16_shr(v0, 4);
                let a0l = v128_load32_splat(qp0.add(kk) as *const u32);
                let a0h = v128_load32_splat(qp0.add(kk + 4) as *const u32);
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w0h, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w0l, d00));
                let a1l = v128_load32_splat(qp1.add(kk) as *const u32);
                let a1h = v128_load32_splat(qp1.add(kk + 4) as *const u32);
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w0h, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w0l, d10));
                let a2l = v128_load32_splat(qp2.add(kk) as *const u32);
                let a2h = v128_load32_splat(qp2.add(kk + 4) as *const u32);
                d20 = i32x4_relaxed_dot_i8x16_i7x16_add(a2h, w0h, i32x4_relaxed_dot_i8x16_i7x16_add(a2l, w0l, d20));
                let a3l = v128_load32_splat(qp3.add(kk) as *const u32);
                let a3h = v128_load32_splat(qp3.add(kk + 4) as *const u32);
                d30 = i32x4_relaxed_dot_i8x16_i7x16_add(a3h, w0h, i32x4_relaxed_dot_i8x16_i7x16_add(a3l, w0l, d30));

                let vec1 = v128_load(wp.add(16) as *const v128);
                let w1l = v128_and(vec1, m0f);
                let w1h = u8x16_shr(vec1, 4);
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w1h, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w1l, d01));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w1h, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w1l, d11));
                d21 = i32x4_relaxed_dot_i8x16_i7x16_add(a2h, w1h, i32x4_relaxed_dot_i8x16_i7x16_add(a2l, w1l, d21));
                d31 = i32x4_relaxed_dot_i8x16_i7x16_add(a3h, w1h, i32x4_relaxed_dot_i8x16_i7x16_add(a3l, w1l, d31));
                kk += 8;
            }
            let sw0 = v128_load(sw.add(c * 8) as *const v128);
            let sw1 = v128_load(sw.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat((*ap0.add(c)) << 3);
            let s0 = f32x4_splat(*sap0.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off0)), f32x4_mul(sw0, s0), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off0)), f32x4_mul(sw1, s0), f01);
            let off1 = i32x4_splat((*ap1.add(c)) << 3);
            let s1 = f32x4_splat(*sap1.add(c));
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off1)), f32x4_mul(sw0, s1), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off1)), f32x4_mul(sw1, s1), f11);
            let off2 = i32x4_splat((*ap2.add(c)) << 3);
            let s2 = f32x4_splat(*sap2.add(c));
            f20 = fmadd(f32x4_convert_i32x4(i32x4_sub(d20, off2)), f32x4_mul(sw0, s2), f20);
            f21 = fmadd(f32x4_convert_i32x4(i32x4_sub(d21, off2)), f32x4_mul(sw1, s2), f21);
            let off3 = i32x4_splat((*ap3.add(c)) << 3);
            let s3 = f32x4_splat(*sap3.add(c));
            f30 = fmadd(f32x4_convert_i32x4(i32x4_sub(d30, off3)), f32x4_mul(sw0, s3), f30);
            f31 = fmadd(f32x4_convert_i32x4(i32x4_sub(d31, off3)), f32x4_mul(sw1, s3), f31);
        }
        v128_store(out.add(r * stride) as *mut v128, f00);
        v128_store(out.add(r * stride + 4) as *mut v128, f01);
        v128_store(out.add((r + 1) * stride) as *mut v128, f10);
        v128_store(out.add((r + 1) * stride + 4) as *mut v128, f11);
        v128_store(out.add((r + 2) * stride) as *mut v128, f20);
        v128_store(out.add((r + 2) * stride + 4) as *mut v128, f21);
        v128_store(out.add((r + 3) * stride) as *mut v128, f30);
        v128_store(out.add((r + 3) * stride + 4) as *mut v128, f31);
        r += 4;
    }
    while r + 2 <= rows {
        let (qp0, qp1) = (q.add(r * k), q.add((r + 1) * k));
        let (sap0, sap1) = (sa.add(r * ng), sa.add((r + 1) * ng));
        let (ap0, ap1) = (asum.add(r * ng), asum.add((r + 1) * ng));
        let (mut f00, mut f01) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f10, mut f11) = (f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d10, mut d11) = (i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let wp = w.add(kk * 4);
                let v0 = v128_load(wp as *const v128);
                let vec1 = v128_load(wp.add(16) as *const v128);
                let w0l = v128_and(v0, m0f);
                let w0h = u8x16_shr(v0, 4);
                let w1l = v128_and(vec1, m0f);
                let w1h = u8x16_shr(vec1, 4);
                let a0l = v128_load32_splat(qp0.add(kk) as *const u32);
                let a0h = v128_load32_splat(qp0.add(kk + 4) as *const u32);
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w0h, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w0l, d00));
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w1h, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w1l, d01));
                let a1l = v128_load32_splat(qp1.add(kk) as *const u32);
                let a1h = v128_load32_splat(qp1.add(kk + 4) as *const u32);
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w0h, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w0l, d10));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w1h, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w1l, d11));
                kk += 8;
            }
            let sw0 = v128_load(sw.add(c * 8) as *const v128);
            let sw1 = v128_load(sw.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat((*ap0.add(c)) << 3);
            let s0 = f32x4_splat(*sap0.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off0)), f32x4_mul(sw0, s0), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off0)), f32x4_mul(sw1, s0), f01);
            let off1 = i32x4_splat((*ap1.add(c)) << 3);
            let s1 = f32x4_splat(*sap1.add(c));
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off1)), f32x4_mul(sw0, s1), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off1)), f32x4_mul(sw1, s1), f11);
        }
        v128_store(out.add(r * stride) as *mut v128, f00);
        v128_store(out.add(r * stride + 4) as *mut v128, f01);
        v128_store(out.add((r + 1) * stride) as *mut v128, f10);
        v128_store(out.add((r + 1) * stride + 4) as *mut v128, f11);
        r += 2;
    }
    if r < rows {
        let qp0 = q.add(r * k);
        let sap0 = sa.add(r * ng);
        let ap0 = asum.add(r * ng);
        let (mut f00, mut f01) = (f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01) = (i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let wp = w.add(kk * 4);
                let v0 = v128_load(wp as *const v128);
                let vec1 = v128_load(wp.add(16) as *const v128);
                let a0l = v128_load32_splat(qp0.add(kk) as *const u32);
                let a0h = v128_load32_splat(qp0.add(kk + 4) as *const u32);
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(v0, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(v0, m0f), d00));
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(vec1, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(vec1, m0f), d01));
                kk += 8;
            }
            let sw0 = v128_load(sw.add(c * 8) as *const v128);
            let sw1 = v128_load(sw.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat((*ap0.add(c)) << 3);
            let s0 = f32x4_splat(*sap0.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off0)), f32x4_mul(sw0, s0), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off0)), f32x4_mul(sw1, s0), f01);
        }
        v128_store(out.add(r * stride) as *mut v128, f00);
        v128_store(out.add(r * stride + 4) as *mut v128, f01);
    }
}

/// Quant4/Quant3 双面板 16 输出核（relaxed-simd，rows==1 / rows==2 激活加载减半，4 路累加器饱和流水线）。
#[cfg(target_feature = "relaxed-simd")]
#[allow(clippy::too_many_arguments)]
pub unsafe fn panel4_2p_relaxed(
    q: *const i8,
    sa: *const f32,
    asum: *const i32,
    rows: usize,
    w0: *const u8,
    w1: *const u8,
    sw0: *const f32,
    sw1: *const f32,
    k: usize,
    ng: usize,
    g: usize,
    out: *mut f32,
    stride: usize,
) {
    let m0f = i8x16_splat(0x0F);
    if rows == 1 {
        let (mut f00, mut f01, mut f10, mut f11) = (
            f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0),
        );
        for c in 0..ng {
            let (mut d00, mut d01, mut d10, mut d11) = (
                i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0),
            );
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let a0l = v128_load32_splat(q.add(kk) as *const u32);
                let a0h = v128_load32_splat(q.add(kk + 4) as *const u32);
                let p0 = w0.add(kk * 4);
                let v0a = v128_load(p0 as *const v128);
                let v0b = v128_load(p0.add(16) as *const v128);
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(v0a, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(v0a, m0f), d00));
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(v0b, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(v0b, m0f), d01));
                let p1 = w1.add(kk * 4);
                let v1a = v128_load(p1 as *const v128);
                let v1b = v128_load(p1.add(16) as *const v128);
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(v1a, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(v1a, m0f), d10));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(v1b, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(v1b, m0f), d11));
                kk += 8;
            }
            let off = i32x4_splat((*asum.add(c)) << 3);
            let sc = f32x4_splat(*sa.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off)), f32x4_mul(v128_load(sw0.add(c * 8) as *const v128), sc), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off)), f32x4_mul(v128_load(sw0.add(c * 8 + 4) as *const v128), sc), f01);
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off)), f32x4_mul(v128_load(sw1.add(c * 8) as *const v128), sc), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off)), f32x4_mul(v128_load(sw1.add(c * 8 + 4) as *const v128), sc), f11);
        }
        v128_store(out as *mut v128, f00);
        v128_store(out.add(4) as *mut v128, f01);
        v128_store(out.add(8) as *mut v128, f10);
        v128_store(out.add(12) as *mut v128, f11);
        return;
    }
    let mut r = 0usize;
    while r + 2 <= rows {
        let (qp0, qp1) = (q.add(r * k), q.add((r + 1) * k));
        let (sap0, sap1) = (sa.add(r * ng), sa.add((r + 1) * ng));
        let (ap0, ap1) = (asum.add(r * ng), asum.add((r + 1) * ng));
        let (mut f000, mut f001, mut f010, mut f011) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f100, mut f101, mut f110, mut f111) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d000, mut d001, mut d010, mut d011) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let (mut d100, mut d101, mut d110, mut d111) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let p0 = w0.add(kk * 4);
                let v0a = v128_load(p0 as *const v128);
                let v0b = v128_load(p0.add(16) as *const v128);
                let w0al = v128_and(v0a, m0f);
                let w0ah = u8x16_shr(v0a, 4);
                let w0bl = v128_and(v0b, m0f);
                let w0bh = u8x16_shr(v0b, 4);
                let a0l = v128_load32_splat(qp0.add(kk) as *const u32);
                let a0h = v128_load32_splat(qp0.add(kk + 4) as *const u32);
                let a1l = v128_load32_splat(qp1.add(kk) as *const u32);
                let a1h = v128_load32_splat(qp1.add(kk + 4) as *const u32);
                d000 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w0ah, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w0al, d000));
                d001 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w0bh, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w0bl, d001));
                d100 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w0ah, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w0al, d100));
                d101 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w0bh, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w0bl, d101));

                let p1 = w1.add(kk * 4);
                let v1a = v128_load(p1 as *const v128);
                let v1b = v128_load(p1.add(16) as *const v128);
                let w1al = v128_and(v1a, m0f);
                let w1ah = u8x16_shr(v1a, 4);
                let w1bl = v128_and(v1b, m0f);
                let w1bh = u8x16_shr(v1b, 4);
                d010 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w1ah, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w1al, d010));
                d011 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, w1bh, i32x4_relaxed_dot_i8x16_i7x16_add(a0l, w1bl, d011));
                d110 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w1ah, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w1al, d110));
                d111 = i32x4_relaxed_dot_i8x16_i7x16_add(a1h, w1bh, i32x4_relaxed_dot_i8x16_i7x16_add(a1l, w1bl, d111));
                kk += 8;
            }
            let s0a = v128_load(sw0.add(c * 8) as *const v128);
            let s0b = v128_load(sw0.add(c * 8 + 4) as *const v128);
            let s1a = v128_load(sw1.add(c * 8) as *const v128);
            let s1b = v128_load(sw1.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat((*ap0.add(c)) << 3);
            let sa0 = f32x4_splat(*sap0.add(c));
            f000 = fmadd(f32x4_convert_i32x4(i32x4_sub(d000, off0)), f32x4_mul(s0a, sa0), f000);
            f001 = fmadd(f32x4_convert_i32x4(i32x4_sub(d001, off0)), f32x4_mul(s0b, sa0), f001);
            f010 = fmadd(f32x4_convert_i32x4(i32x4_sub(d010, off0)), f32x4_mul(s1a, sa0), f010);
            f011 = fmadd(f32x4_convert_i32x4(i32x4_sub(d011, off0)), f32x4_mul(s1b, sa0), f011);
            let off1 = i32x4_splat((*ap1.add(c)) << 3);
            let sa1 = f32x4_splat(*sap1.add(c));
            f100 = fmadd(f32x4_convert_i32x4(i32x4_sub(d100, off1)), f32x4_mul(s0a, sa1), f100);
            f101 = fmadd(f32x4_convert_i32x4(i32x4_sub(d101, off1)), f32x4_mul(s0b, sa1), f101);
            f110 = fmadd(f32x4_convert_i32x4(i32x4_sub(d110, off1)), f32x4_mul(s1a, sa1), f110);
            f111 = fmadd(f32x4_convert_i32x4(i32x4_sub(d111, off1)), f32x4_mul(s1b, sa1), f111);
        }
        v128_store(out.add(r * stride) as *mut v128, f000);
        v128_store(out.add(r * stride + 4) as *mut v128, f001);
        v128_store(out.add(r * stride + 8) as *mut v128, f010);
        v128_store(out.add(r * stride + 12) as *mut v128, f011);
        v128_store(out.add((r + 1) * stride) as *mut v128, f100);
        v128_store(out.add((r + 1) * stride + 4) as *mut v128, f101);
        v128_store(out.add((r + 1) * stride + 8) as *mut v128, f110);
        v128_store(out.add((r + 1) * stride + 12) as *mut v128, f111);
        r += 2;
    }
    if r < rows {
        panel4_2p_relaxed(q.add(r * k), sa.add(r * ng), asum.add(r * ng), 1, w0, w1, sw0, sw1, k, ng, g, out.add(r * stride), stride);
    }
}

/// 专用于 Quant4 greedy LM-head 的四面板 32 输出融合 argmax 核（跳过 PAD_ID=0，零中间缓冲）。
#[cfg(target_feature = "relaxed-simd")]
#[allow(clippy::too_many_arguments)]
pub unsafe fn lm_head_argmax_4p_relaxed(
    q: *const i8,
    sa: *const f32,
    asum: *const i32,
    w_all: *const u8,
    sw_all: *const f32,
    n: usize,
    k: usize,
    ng: usize,
    g: usize,
) -> u32 {
    let m0f = i8x16_splat(0x0F);
    let pb = k * 4;
    let sb = ng * 8;
    let np = n.div_ceil(8);
    let mut best_v = f32::NEG_INFINITY;
    let mut best_i = 2u32;
    let mut jp = 0usize;

    let mut check_vec = |vals: v128, base_idx: usize| {
        let lane_max = hmax(vals);
        if lane_max > best_v {
            let arr: [f32; 4] = core::mem::transmute(vals);
            for l in 0..4 {
                let idx = base_idx + l;
                if idx > 0 && idx < n && arr[l] > best_v {
                    best_v = arr[l];
                    best_i = idx as u32;
                }
            }
        }
    };

    while jp + 4 <= np && (jp + 4) * 8 <= n {
        let (p0, p1, p2, p3) = (
            w_all.add(jp * pb),
            w_all.add((jp + 1) * pb),
            w_all.add((jp + 2) * pb),
            w_all.add((jp + 3) * pb),
        );
        let (s0p, s1p, s2p, s3p) = (
            sw_all.add(jp * sb),
            sw_all.add((jp + 1) * sb),
            sw_all.add((jp + 2) * sb),
            sw_all.add((jp + 3) * sb),
        );
        let (mut f00, mut f01, mut f10, mut f11) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f20, mut f21, mut f30, mut f31) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01, mut d10, mut d11) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let (mut d20, mut d21, mut d30, mut d31) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let a0l = v128_load32_splat(q.add(kk) as *const u32);
                let a0h = v128_load32_splat(q.add(kk + 4) as *const u32);
                let off = kk * 4;
                let w0a = v128_load(p0.add(off) as *const v128);
                let w0b = v128_load(p0.add(off + 16) as *const v128);
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w0a, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w0a, m0f), d00));
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w0b, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w0b, m0f), d01));
                let w1a = v128_load(p1.add(off) as *const v128);
                let w1b = v128_load(p1.add(off + 16) as *const v128);
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w1a, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w1a, m0f), d10));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w1b, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w1b, m0f), d11));
                let w2a = v128_load(p2.add(off) as *const v128);
                let w2b = v128_load(p2.add(off + 16) as *const v128);
                d20 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w2a, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w2a, m0f), d20));
                d21 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w2b, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w2b, m0f), d21));
                let w3a = v128_load(p3.add(off) as *const v128);
                let w3b = v128_load(p3.add(off + 16) as *const v128);
                d30 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w3a, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w3a, m0f), d30));
                d31 = i32x4_relaxed_dot_i8x16_i7x16_add(a0h, u8x16_shr(w3b, 4), i32x4_relaxed_dot_i8x16_i7x16_add(a0l, v128_and(w3b, m0f), d31));
                kk += 8;
            }
            let off_a = i32x4_splat((*asum.add(c)) << 3);
            let sc = f32x4_splat(*sa.add(c));
            let sbase = c * 8;
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off_a)), f32x4_mul(v128_load(s0p.add(sbase) as *const v128), sc), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off_a)), f32x4_mul(v128_load(s0p.add(sbase + 4) as *const v128), sc), f01);
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off_a)), f32x4_mul(v128_load(s1p.add(sbase) as *const v128), sc), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off_a)), f32x4_mul(v128_load(s1p.add(sbase + 4) as *const v128), sc), f11);
            f20 = fmadd(f32x4_convert_i32x4(i32x4_sub(d20, off_a)), f32x4_mul(v128_load(s2p.add(sbase) as *const v128), sc), f20);
            f21 = fmadd(f32x4_convert_i32x4(i32x4_sub(d21, off_a)), f32x4_mul(v128_load(s2p.add(sbase + 4) as *const v128), sc), f21);
            f30 = fmadd(f32x4_convert_i32x4(i32x4_sub(d30, off_a)), f32x4_mul(v128_load(s3p.add(sbase) as *const v128), sc), f30);
            f31 = fmadd(f32x4_convert_i32x4(i32x4_sub(d31, off_a)), f32x4_mul(v128_load(s3p.add(sbase + 4) as *const v128), sc), f31);
        }
        let j0 = jp * 8;
        check_vec(f00, j0);
        check_vec(f01, j0 + 4);
        check_vec(f10, j0 + 8);
        check_vec(f11, j0 + 12);
        check_vec(f20, j0 + 16);
        check_vec(f21, j0 + 20);
        check_vec(f30, j0 + 24);
        check_vec(f31, j0 + 28);
        jp += 4;
    }

    let mut tail = [0.0f32; 8];
    while jp < np {
        panel4_f32_relaxed(
            q, sa, asum, 1,
            w_all.add(jp * pb), sw_all.add(jp * sb),
            k, ng, g, tail.as_mut_ptr(), 8,
        );
        let j0 = jp * 8;
        let cols = 8.min(n - j0);
        for l in 0..cols {
            let idx = j0 + l;
            if idx > 0 && tail[l] > best_v {
                best_v = tail[l];
                best_i = idx as u32;
            }
        }
        jp += 1;
    }
    best_i
}

/// 预展开 `sw_f32` 版 Quant2Lut 单面板核（relaxed-simd）。
#[cfg(target_feature = "relaxed-simd")]
#[allow(clippy::too_many_arguments)]
pub unsafe fn panel2_f32_relaxed(
    q: *const i8,
    sa: *const f32,
    asum: *const i32,
    rows: usize,
    w: *const u8,
    sw: *const f32,
    lut_u7: &[u8; 16],
    lut_u7_hi: &[u8; 16],
    u7_off: i32,
    k: usize,
    ng: usize,
    g: usize,
    out: *mut f32,
    stride: usize,
) {
    let lut_lo = v128_load(lut_u7.as_ptr() as *const v128);
    let lut_hi = v128_load(lut_u7_hi.as_ptr() as *const v128);
    let m0f = i8x16_splat(0x0F);
    let mut r = 0usize;
    while r + 4 <= rows {
        let (qp0, qp1, qp2, qp3) = (q.add(r * k), q.add((r + 1) * k), q.add((r + 2) * k), q.add((r + 3) * k));
        let (sap0, sap1, sap2, sap3) = (sa.add(r * ng), sa.add((r + 1) * ng), sa.add((r + 2) * ng), sa.add((r + 3) * ng));
        let (ap0, ap1, ap2, ap3) = (asum.add(r * ng), asum.add((r + 1) * ng), asum.add((r + 2) * ng), asum.add((r + 3) * ng));
        let (mut f00, mut f01) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f10, mut f11) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f20, mut f21) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f30, mut f31) = (f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d10, mut d11) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d20, mut d21) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d30, mut d31) = (i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let wp = w.add(kk * 2);
                let v0 = v128_load(wp as *const v128);
                let (v0l, v0h) = (v128_and(v0, m0f), u8x16_shr(v0, 4));
                let (w0_0, w0_1, w0_2, w0_3) = (
                    i8x16_swizzle(lut_lo, v0l), i8x16_swizzle(lut_hi, v0l),
                    i8x16_swizzle(lut_lo, v0h), i8x16_swizzle(lut_hi, v0h),
                );
                let (a0_0, a0_1, a0_2, a0_3) = (
                    v128_load32_splat(qp0.add(kk) as *const u32), v128_load32_splat(qp0.add(kk + 4) as *const u32),
                    v128_load32_splat(qp0.add(kk + 8) as *const u32), v128_load32_splat(qp0.add(kk + 12) as *const u32),
                );
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, w0_3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, w0_2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, w0_1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, w0_0, d00))));
                let (a1_0, a1_1, a1_2, a1_3) = (
                    v128_load32_splat(qp1.add(kk) as *const u32), v128_load32_splat(qp1.add(kk + 4) as *const u32),
                    v128_load32_splat(qp1.add(kk + 8) as *const u32), v128_load32_splat(qp1.add(kk + 12) as *const u32),
                );
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, w0_3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, w0_2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, w0_1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, w0_0, d10))));
                let (a2_0, a2_1, a2_2, a2_3) = (
                    v128_load32_splat(qp2.add(kk) as *const u32), v128_load32_splat(qp2.add(kk + 4) as *const u32),
                    v128_load32_splat(qp2.add(kk + 8) as *const u32), v128_load32_splat(qp2.add(kk + 12) as *const u32),
                );
                d20 = i32x4_relaxed_dot_i8x16_i7x16_add(a2_3, w0_3, i32x4_relaxed_dot_i8x16_i7x16_add(a2_2, w0_2, i32x4_relaxed_dot_i8x16_i7x16_add(a2_1, w0_1, i32x4_relaxed_dot_i8x16_i7x16_add(a2_0, w0_0, d20))));
                let (a3_0, a3_1, a3_2, a3_3) = (
                    v128_load32_splat(qp3.add(kk) as *const u32), v128_load32_splat(qp3.add(kk + 4) as *const u32),
                    v128_load32_splat(qp3.add(kk + 8) as *const u32), v128_load32_splat(qp3.add(kk + 12) as *const u32),
                );
                d30 = i32x4_relaxed_dot_i8x16_i7x16_add(a3_3, w0_3, i32x4_relaxed_dot_i8x16_i7x16_add(a3_2, w0_2, i32x4_relaxed_dot_i8x16_i7x16_add(a3_1, w0_1, i32x4_relaxed_dot_i8x16_i7x16_add(a3_0, w0_0, d30))));

                let vec1 = v128_load(wp.add(16) as *const v128);
                let (v1l, v1h) = (v128_and(vec1, m0f), u8x16_shr(vec1, 4));
                let (w1_0, w1_1, w1_2, w1_3) = (
                    i8x16_swizzle(lut_lo, v1l), i8x16_swizzle(lut_hi, v1l),
                    i8x16_swizzle(lut_lo, v1h), i8x16_swizzle(lut_hi, v1h),
                );
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, w1_3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, w1_2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, w1_1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, w1_0, d01))));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, w1_3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, w1_2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, w1_1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, w1_0, d11))));
                d21 = i32x4_relaxed_dot_i8x16_i7x16_add(a2_3, w1_3, i32x4_relaxed_dot_i8x16_i7x16_add(a2_2, w1_2, i32x4_relaxed_dot_i8x16_i7x16_add(a2_1, w1_1, i32x4_relaxed_dot_i8x16_i7x16_add(a2_0, w1_0, d21))));
                d31 = i32x4_relaxed_dot_i8x16_i7x16_add(a3_3, w1_3, i32x4_relaxed_dot_i8x16_i7x16_add(a3_2, w1_2, i32x4_relaxed_dot_i8x16_i7x16_add(a3_1, w1_1, i32x4_relaxed_dot_i8x16_i7x16_add(a3_0, w1_0, d31))));
                kk += 16;
            }
            let sw0 = v128_load(sw.add(c * 8) as *const v128);
            let sw1 = v128_load(sw.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat(*ap0.add(c) * u7_off);
            let s0 = f32x4_splat(*sap0.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off0)), f32x4_mul(sw0, s0), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off0)), f32x4_mul(sw1, s0), f01);
            let off1 = i32x4_splat(*ap1.add(c) * u7_off);
            let s1 = f32x4_splat(*sap1.add(c));
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off1)), f32x4_mul(sw0, s1), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off1)), f32x4_mul(sw1, s1), f11);
            let off2 = i32x4_splat(*ap2.add(c) * u7_off);
            let s2 = f32x4_splat(*sap2.add(c));
            f20 = fmadd(f32x4_convert_i32x4(i32x4_sub(d20, off2)), f32x4_mul(sw0, s2), f20);
            f21 = fmadd(f32x4_convert_i32x4(i32x4_sub(d21, off2)), f32x4_mul(sw1, s2), f21);
            let off3 = i32x4_splat(*ap3.add(c) * u7_off);
            let s3 = f32x4_splat(*sap3.add(c));
            f30 = fmadd(f32x4_convert_i32x4(i32x4_sub(d30, off3)), f32x4_mul(sw0, s3), f30);
            f31 = fmadd(f32x4_convert_i32x4(i32x4_sub(d31, off3)), f32x4_mul(sw1, s3), f31);
        }
        v128_store(out.add(r * stride) as *mut v128, f00);
        v128_store(out.add(r * stride + 4) as *mut v128, f01);
        v128_store(out.add((r + 1) * stride) as *mut v128, f10);
        v128_store(out.add((r + 1) * stride + 4) as *mut v128, f11);
        v128_store(out.add((r + 2) * stride) as *mut v128, f20);
        v128_store(out.add((r + 2) * stride + 4) as *mut v128, f21);
        v128_store(out.add((r + 3) * stride) as *mut v128, f30);
        v128_store(out.add((r + 3) * stride + 4) as *mut v128, f31);
        r += 4;
    }
    while r + 2 <= rows {
        let (qp0, qp1) = (q.add(r * k), q.add((r + 1) * k));
        let (sap0, sap1) = (sa.add(r * ng), sa.add((r + 1) * ng));
        let (ap0, ap1) = (asum.add(r * ng), asum.add((r + 1) * ng));
        let (mut f00, mut f01) = (f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f10, mut f11) = (f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01) = (i32x4_splat(0), i32x4_splat(0));
            let (mut d10, mut d11) = (i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let wp = w.add(kk * 2);
                let v0 = v128_load(wp as *const v128);
                let vec1 = v128_load(wp.add(16) as *const v128);
                let (v0l, v0h) = (v128_and(v0, m0f), u8x16_shr(v0, 4));
                let (v1l, v1h) = (v128_and(vec1, m0f), u8x16_shr(vec1, 4));
                let (a0_0, a0_1, a0_2, a0_3) = (
                    v128_load32_splat(qp0.add(kk) as *const u32), v128_load32_splat(qp0.add(kk + 4) as *const u32),
                    v128_load32_splat(qp0.add(kk + 8) as *const u32), v128_load32_splat(qp0.add(kk + 12) as *const u32),
                );
                let (a1_0, a1_1, a1_2, a1_3) = (
                    v128_load32_splat(qp1.add(kk) as *const u32), v128_load32_splat(qp1.add(kk + 4) as *const u32),
                    v128_load32_splat(qp1.add(kk + 8) as *const u32), v128_load32_splat(qp1.add(kk + 12) as *const u32),
                );
                let (w0_0, w0_1, w0_2, w0_3) = (
                    i8x16_swizzle(lut_lo, v0l), i8x16_swizzle(lut_hi, v0l),
                    i8x16_swizzle(lut_lo, v0h), i8x16_swizzle(lut_hi, v0h),
                );
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, w0_3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, w0_2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, w0_1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, w0_0, d00))));
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, w0_3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, w0_2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, w0_1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, w0_0, d10))));
                let (w1_0, w1_1, w1_2, w1_3) = (
                    i8x16_swizzle(lut_lo, v1l), i8x16_swizzle(lut_hi, v1l),
                    i8x16_swizzle(lut_lo, v1h), i8x16_swizzle(lut_hi, v1h),
                );
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, w1_3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, w1_2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, w1_1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, w1_0, d01))));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, w1_3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, w1_2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, w1_1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, w1_0, d11))));
                kk += 16;
            }
            let sw0 = v128_load(sw.add(c * 8) as *const v128);
            let sw1 = v128_load(sw.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat(*ap0.add(c) * u7_off);
            let s0 = f32x4_splat(*sap0.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off0)), f32x4_mul(sw0, s0), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off0)), f32x4_mul(sw1, s0), f01);
            let off1 = i32x4_splat(*ap1.add(c) * u7_off);
            let s1 = f32x4_splat(*sap1.add(c));
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off1)), f32x4_mul(sw0, s1), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off1)), f32x4_mul(sw1, s1), f11);
        }
        v128_store(out.add(r * stride) as *mut v128, f00);
        v128_store(out.add(r * stride + 4) as *mut v128, f01);
        v128_store(out.add((r + 1) * stride) as *mut v128, f10);
        v128_store(out.add((r + 1) * stride + 4) as *mut v128, f11);
        r += 2;
    }
    if r < rows {
        let qp0 = q.add(r * k);
        let sap0 = sa.add(r * ng);
        let ap0 = asum.add(r * ng);
        let (mut f00, mut f01) = (f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01) = (i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let wp = w.add(kk * 2);
                let v0 = v128_load(wp as *const v128);
                let vec1 = v128_load(wp.add(16) as *const v128);
                let (v0l, v0h) = (v128_and(v0, m0f), u8x16_shr(v0, 4));
                let (v1l, v1h) = (v128_and(vec1, m0f), u8x16_shr(vec1, 4));
                let (a0_0, a0_1, a0_2, a0_3) = (
                    v128_load32_splat(qp0.add(kk) as *const u32), v128_load32_splat(qp0.add(kk + 4) as *const u32),
                    v128_load32_splat(qp0.add(kk + 8) as *const u32), v128_load32_splat(qp0.add(kk + 12) as *const u32),
                );
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, i8x16_swizzle(lut_hi, v0h), i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, i8x16_swizzle(lut_lo, v0h), i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, i8x16_swizzle(lut_hi, v0l), i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, i8x16_swizzle(lut_lo, v0l), d00))));
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, i8x16_swizzle(lut_hi, v1h), i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, i8x16_swizzle(lut_lo, v1h), i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, i8x16_swizzle(lut_hi, v1l), i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, i8x16_swizzle(lut_lo, v1l), d01))));
                kk += 16;
            }
            let sw0 = v128_load(sw.add(c * 8) as *const v128);
            let sw1 = v128_load(sw.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat(*ap0.add(c) * u7_off);
            let s0 = f32x4_splat(*sap0.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off0)), f32x4_mul(sw0, s0), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off0)), f32x4_mul(sw1, s0), f01);
        }
        v128_store(out.add(r * stride) as *mut v128, f00);
        v128_store(out.add(r * stride + 4) as *mut v128, f01);
    }
}

/// Quant2Lut 双面板 16 输出核（relaxed-simd，激活加载与 swizzle 分离，rows==1 / rows==2 饱和流水线）。
#[cfg(target_feature = "relaxed-simd")]
#[allow(clippy::too_many_arguments)]
pub unsafe fn panel2_2p_relaxed(
    q: *const i8,
    sa: *const f32,
    asum: *const i32,
    rows: usize,
    w0: *const u8,
    w1: *const u8,
    sw0: *const f32,
    sw1: *const f32,
    lut_u7: &[u8; 16],
    lut_u7_hi: &[u8; 16],
    u7_off: i32,
    k: usize,
    ng: usize,
    g: usize,
    out: *mut f32,
    stride: usize,
) {
    let lut_lo = v128_load(lut_u7.as_ptr() as *const v128);
    let lut_hi = v128_load(lut_u7_hi.as_ptr() as *const v128);
    let m0f = i8x16_splat(0x0F);
    if rows == 1 {
        let (mut f00, mut f01, mut f10, mut f11) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d00, mut d01, mut d10, mut d11) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let (a0, a1, a2, a3) = (
                    v128_load32_splat(q.add(kk) as *const u32), v128_load32_splat(q.add(kk + 4) as *const u32),
                    v128_load32_splat(q.add(kk + 8) as *const u32), v128_load32_splat(q.add(kk + 12) as *const u32),
                );
                let p0 = w0.add(kk * 2);
                let v0a = v128_load(p0 as *const v128);
                let v0b = v128_load(p0.add(16) as *const v128);
                let (l0a, h0a) = (v128_and(v0a, m0f), u8x16_shr(v0a, 4));
                let (l0b, h0b) = (v128_and(v0b, m0f), u8x16_shr(v0b, 4));
                d00 = i32x4_relaxed_dot_i8x16_i7x16_add(a3, i8x16_swizzle(lut_hi, h0a), i32x4_relaxed_dot_i8x16_i7x16_add(a2, i8x16_swizzle(lut_lo, h0a), i32x4_relaxed_dot_i8x16_i7x16_add(a1, i8x16_swizzle(lut_hi, l0a), i32x4_relaxed_dot_i8x16_i7x16_add(a0, i8x16_swizzle(lut_lo, l0a), d00))));
                d01 = i32x4_relaxed_dot_i8x16_i7x16_add(a3, i8x16_swizzle(lut_hi, h0b), i32x4_relaxed_dot_i8x16_i7x16_add(a2, i8x16_swizzle(lut_lo, h0b), i32x4_relaxed_dot_i8x16_i7x16_add(a1, i8x16_swizzle(lut_hi, l0b), i32x4_relaxed_dot_i8x16_i7x16_add(a0, i8x16_swizzle(lut_lo, l0b), d01))));
                let p1 = w1.add(kk * 2);
                let v1a = v128_load(p1 as *const v128);
                let v1b = v128_load(p1.add(16) as *const v128);
                let (l1a, h1a) = (v128_and(v1a, m0f), u8x16_shr(v1a, 4));
                let (l1b, h1b) = (v128_and(v1b, m0f), u8x16_shr(v1b, 4));
                d10 = i32x4_relaxed_dot_i8x16_i7x16_add(a3, i8x16_swizzle(lut_hi, h1a), i32x4_relaxed_dot_i8x16_i7x16_add(a2, i8x16_swizzle(lut_lo, h1a), i32x4_relaxed_dot_i8x16_i7x16_add(a1, i8x16_swizzle(lut_hi, l1a), i32x4_relaxed_dot_i8x16_i7x16_add(a0, i8x16_swizzle(lut_lo, l1a), d10))));
                d11 = i32x4_relaxed_dot_i8x16_i7x16_add(a3, i8x16_swizzle(lut_hi, h1b), i32x4_relaxed_dot_i8x16_i7x16_add(a2, i8x16_swizzle(lut_lo, h1b), i32x4_relaxed_dot_i8x16_i7x16_add(a1, i8x16_swizzle(lut_hi, l1b), i32x4_relaxed_dot_i8x16_i7x16_add(a0, i8x16_swizzle(lut_lo, l1b), d11))));
                kk += 16;
            }
            let off = i32x4_splat(*asum.add(c) * u7_off);
            let sc = f32x4_splat(*sa.add(c));
            f00 = fmadd(f32x4_convert_i32x4(i32x4_sub(d00, off)), f32x4_mul(v128_load(sw0.add(c * 8) as *const v128), sc), f00);
            f01 = fmadd(f32x4_convert_i32x4(i32x4_sub(d01, off)), f32x4_mul(v128_load(sw0.add(c * 8 + 4) as *const v128), sc), f01);
            f10 = fmadd(f32x4_convert_i32x4(i32x4_sub(d10, off)), f32x4_mul(v128_load(sw1.add(c * 8) as *const v128), sc), f10);
            f11 = fmadd(f32x4_convert_i32x4(i32x4_sub(d11, off)), f32x4_mul(v128_load(sw1.add(c * 8 + 4) as *const v128), sc), f11);
        }
        v128_store(out as *mut v128, f00);
        v128_store(out.add(4) as *mut v128, f01);
        v128_store(out.add(8) as *mut v128, f10);
        v128_store(out.add(12) as *mut v128, f11);
        return;
    }
    let mut r = 0usize;
    while r + 2 <= rows {
        let (qp0, qp1) = (q.add(r * k), q.add((r + 1) * k));
        let (sap0, sap1) = (sa.add(r * ng), sa.add((r + 1) * ng));
        let (ap0, ap1) = (asum.add(r * ng), asum.add((r + 1) * ng));
        let (mut f000, mut f001, mut f010, mut f011) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        let (mut f100, mut f101, mut f110, mut f111) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        for c in 0..ng {
            let (mut d000, mut d001, mut d010, mut d011) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let (mut d100, mut d101, mut d110, mut d111) = (i32x4_splat(0), i32x4_splat(0), i32x4_splat(0), i32x4_splat(0));
            let mut kk = c * g;
            let kend = kk + g;
            while kk < kend {
                let (a0_0, a0_1, a0_2, a0_3) = (
                    v128_load32_splat(qp0.add(kk) as *const u32), v128_load32_splat(qp0.add(kk + 4) as *const u32),
                    v128_load32_splat(qp0.add(kk + 8) as *const u32), v128_load32_splat(qp0.add(kk + 12) as *const u32),
                );
                let (a1_0, a1_1, a1_2, a1_3) = (
                    v128_load32_splat(qp1.add(kk) as *const u32), v128_load32_splat(qp1.add(kk + 4) as *const u32),
                    v128_load32_splat(qp1.add(kk + 8) as *const u32), v128_load32_splat(qp1.add(kk + 12) as *const u32),
                );
                let p0 = w0.add(kk * 2);
                let v0a = v128_load(p0 as *const v128);
                let (l0a, h0a) = (v128_and(v0a, m0f), u8x16_shr(v0a, 4));
                let (wa0, wa1, wa2, wa3) = (i8x16_swizzle(lut_lo, l0a), i8x16_swizzle(lut_hi, l0a), i8x16_swizzle(lut_lo, h0a), i8x16_swizzle(lut_hi, h0a));
                d000 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, wa3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, wa2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, wa1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, wa0, d000))));
                d100 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, wa3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, wa2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, wa1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, wa0, d100))));
                let v0b = v128_load(p0.add(16) as *const v128);
                let (l0b, h0b) = (v128_and(v0b, m0f), u8x16_shr(v0b, 4));
                let (wb0, wb1, wb2, wb3) = (i8x16_swizzle(lut_lo, l0b), i8x16_swizzle(lut_hi, l0b), i8x16_swizzle(lut_lo, h0b), i8x16_swizzle(lut_hi, h0b));
                d001 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, wb3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, wb2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, wb1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, wb0, d001))));
                d101 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, wb3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, wb2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, wb1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, wb0, d101))));

                let p1 = w1.add(kk * 2);
                let v1a = v128_load(p1 as *const v128);
                let (l1a, h1a) = (v128_and(v1a, m0f), u8x16_shr(v1a, 4));
                let (wc0, wc1, wc2, wc3) = (i8x16_swizzle(lut_lo, l1a), i8x16_swizzle(lut_hi, l1a), i8x16_swizzle(lut_lo, h1a), i8x16_swizzle(lut_hi, h1a));
                d010 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, wc3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, wc2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, wc1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, wc0, d010))));
                d110 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, wc3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, wc2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, wc1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, wc0, d110))));
                let v1b = v128_load(p1.add(16) as *const v128);
                let (l1b, h1b) = (v128_and(v1b, m0f), u8x16_shr(v1b, 4));
                let (wd0, wd1, wd2, wd3) = (i8x16_swizzle(lut_lo, l1b), i8x16_swizzle(lut_hi, l1b), i8x16_swizzle(lut_lo, h1b), i8x16_swizzle(lut_hi, h1b));
                d011 = i32x4_relaxed_dot_i8x16_i7x16_add(a0_3, wd3, i32x4_relaxed_dot_i8x16_i7x16_add(a0_2, wd2, i32x4_relaxed_dot_i8x16_i7x16_add(a0_1, wd1, i32x4_relaxed_dot_i8x16_i7x16_add(a0_0, wd0, d011))));
                d111 = i32x4_relaxed_dot_i8x16_i7x16_add(a1_3, wd3, i32x4_relaxed_dot_i8x16_i7x16_add(a1_2, wd2, i32x4_relaxed_dot_i8x16_i7x16_add(a1_1, wd1, i32x4_relaxed_dot_i8x16_i7x16_add(a1_0, wd0, d111))));
                kk += 16;
            }
            let s0a = v128_load(sw0.add(c * 8) as *const v128);
            let s0b = v128_load(sw0.add(c * 8 + 4) as *const v128);
            let s1a = v128_load(sw1.add(c * 8) as *const v128);
            let s1b = v128_load(sw1.add(c * 8 + 4) as *const v128);
            let off0 = i32x4_splat(*ap0.add(c) * u7_off);
            let sa0 = f32x4_splat(*sap0.add(c));
            f000 = fmadd(f32x4_convert_i32x4(i32x4_sub(d000, off0)), f32x4_mul(s0a, sa0), f000);
            f001 = fmadd(f32x4_convert_i32x4(i32x4_sub(d001, off0)), f32x4_mul(s0b, sa0), f001);
            f010 = fmadd(f32x4_convert_i32x4(i32x4_sub(d010, off0)), f32x4_mul(s1a, sa0), f010);
            f011 = fmadd(f32x4_convert_i32x4(i32x4_sub(d011, off0)), f32x4_mul(s1b, sa0), f011);
            let off1 = i32x4_splat(*ap1.add(c) * u7_off);
            let sa1 = f32x4_splat(*sap1.add(c));
            f100 = fmadd(f32x4_convert_i32x4(i32x4_sub(d100, off1)), f32x4_mul(s0a, sa1), f100);
            f101 = fmadd(f32x4_convert_i32x4(i32x4_sub(d101, off1)), f32x4_mul(s0b, sa1), f101);
            f110 = fmadd(f32x4_convert_i32x4(i32x4_sub(d110, off1)), f32x4_mul(s1a, sa1), f110);
            f111 = fmadd(f32x4_convert_i32x4(i32x4_sub(d111, off1)), f32x4_mul(s1b, sa1), f111);
        }
        v128_store(out.add(r * stride) as *mut v128, f000);
        v128_store(out.add(r * stride + 4) as *mut v128, f001);
        v128_store(out.add(r * stride + 8) as *mut v128, f010);
        v128_store(out.add(r * stride + 12) as *mut v128, f011);
        v128_store(out.add((r + 1) * stride) as *mut v128, f100);
        v128_store(out.add((r + 1) * stride + 4) as *mut v128, f101);
        v128_store(out.add((r + 1) * stride + 8) as *mut v128, f110);
        v128_store(out.add((r + 1) * stride + 12) as *mut v128, f111);
        r += 2;
    }
    if r < rows {
        panel2_2p_relaxed(q.add(r * k), sa.add(r * ng), asum.add(r * ng), 1, w0, w1, sw0, sw1, lut_u7, lut_u7_hi, u7_off, k, ng, g, out.add(r * stride), stride);
    }
}
