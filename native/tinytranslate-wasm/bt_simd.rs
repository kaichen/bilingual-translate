// SPDX-License-Identifier: Apache-2.0
// 在上游 wasm_simd 内复用相同的乘加与归约顺序。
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
