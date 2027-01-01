export interface Tensor {
    dtype: number;
    group: number;
    rows: number;
    cols: number;
    raw: Uint8Array;
}

export function parsePack(buf: ArrayBuffer) {
    const v = new DataView(buf);
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let at = 0;
    const u8 = () => v.getUint8(at++);
    const u16 = () => v.getUint16((at += 2) - 2, true);
    const u32 = () => v.getUint32((at += 4) - 4, true);
    const bytes = (n: number) => new Uint8Array(buf, (at += n) - n, n);
    const str = (n: number) => decoder.decode(bytes(n));
    if (str(8) !== 'TTPACK03') throw Error('无效 TTPACK03');
    const kind = u8(), flags = u8(), lang = str(u8());
    const vocab = u32(), emb = u32(), dim = u32(), ff = u32();
    const enc = u16(), dec = u16(), sharedEnc = u16(), sharedDec = u16();
    const heads = u16(), encKV = u16(), decKV = u16(), crossKV = u16();
    const limit = u16(), taps = u16(), rank = u16(), bits = u16();
    const count = u32(), total = u32();
    if (kind < 1 || kind > 4 || flags > 7 || vocab < 4 || vocab > 512000 ||
        !emb || !dim || !ff || emb % 16 || dim % 16 || ff % 16 || emb > 8192 || dim > 8192 || ff > 32768 ||
        !enc || !dec || enc > 128 || dec > 128 || sharedEnc > enc || sharedDec > dec ||
        !heads || dim % (2 * heads) || dim / heads > 128 || [encKV, decKV, crossKV].some(k => !k || heads % k) ||
        limit < 4 || limit > 16384 || ((flags & 2) && (taps < 2 || taps > 32)) ||
        rank > 512 || bits > 64 || count > 512000 || total > 16384) throw Error('无效 TTPACK03 header');
    const pieces: string[] = [];
    const scores = new Float32Array(count);
    let arena = 0;
    for (let i = 0; i < count; i++) {
        const len = u16();
        if ((arena += len) > 64 * 1024 ** 2) throw Error('词表过大');
        pieces.push(str(len));
        const score = v.getFloat32((at += 4) - 4, true);
        scores[i] = Number.isFinite(score) ? score : -100;
    }
    const tensors = new Map<string, Tensor>();
    for (let i = 0; i < total; i++) {
        const len = u16();
        if (len > 1024) throw Error('张量名过长');
        const name = str(len), dtype = u8(), group = u16(), rows = u32(), cols = u32();
        const size = u32(), high = u32(), n = rows * cols;
        const expected = dtype < 2 ? n * (4 >> dtype) :
            2 * n / group + n * [0, 0, 8, 4, 3, 2][dtype] / 8 + (dtype === 5 ? 2 : 0);
        if (!n || high || size > 256 * 1024 ** 2 || size !== expected || tensors.has(name) ||
            (dtype >= 2 && (!group || group > 64 || group % 16 || cols % group))) throw Error('无效张量 ' + name);
        tensors.set(name, { dtype, group, rows, cols, raw: bytes(size) });
    }
    if (at !== buf.byteLength) throw Error('TTPACK03 尾部数据异常');
    return { kind, flags, lang, vocab, emb, dim, ff, enc, dec, sharedEnc, sharedDec, heads,
        encKV, decKV, crossKV, limit, taps, rank, bits, pieces, scores, tensors };
}

// 预计算 65536 项 IEEE-754 FP16 -> FP32 查表，消除 50MB 权重上传时的逐元素幂运算。
const F16_TO_F32 = (() => {
    const table = new Float32Array(65536);
    for (let h = 0; h < 65536; h++) {
        const e = (h >> 10) & 31, m = h & 1023;
        table[h] = (h & 32768 ? -1 : 1) * (e === 31 ? (m ? NaN : Infinity) : e ? (1024 + m) * 2 ** (e - 25) : m * 2 ** -24);
    }
    return table;
})();

function half(h: number) {
    return F16_TO_F32[h & 0xffff];
}

// Q3 单字节查表（低 4 位）减少上传期位运算与分支。
const Q3_NIB_LUT = new Uint8Array(8);
for (let i = 0; i < 8; i++) {
    const sign = i & 4;
    const mag = 1 + 2 * (i & 1) + 4 * ((i >> 1) & 1);
    Q3_NIB_LUT[i] = 7 + (sign ? mag : -mag);
}

// 上传前统一 Q3/Q4 为相邻半字节；Q2 保留原码和每张表的中间值。scale 的低、高字节分区存储。
export function packWeights({ dtype, group, rows, cols, raw }: Tensor) {
    const n = rows * cols;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (dtype < 2) {
        const data = new Float32Array(n);
        if (dtype) {
            if ((raw.byteOffset & 1) === 0) {
                const u16 = new Uint16Array(raw.buffer, raw.byteOffset, n);
                for (let i = 0; i < n; i++) data[i] = F16_TO_F32[u16[i]];
            } else {
                for (let i = 0; i < n; i++) data[i] = F16_TO_F32[raw[i * 2] | (raw[i * 2 + 1] << 8)];
            }
        } else {
            for (let i = 0; i < n; i++) data[i] = view.getFloat32(i * 4, true);
        }
        return { data, mode: 0, codes: 0 };
    }
    const lut = dtype === 5, codes = n / group + Number(lut);
    const data = new Float32Array(codes + n / (lut ? 16 : dtype === 2 ? 4 : 8));
    if (lut) data[0] = F16_TO_F32[view.getUint16(0, true)];
    const scales = raw.subarray(lut ? 2 : 0);
    const nGroups = n / group;
    const scaleMul = dtype === 4 ? 0.5 : 1;
    const dstScaleOffset = Number(lut);
    for (let i = 0; i < nGroups; i++) {
        data[i + dstScaleOffset] = F16_TO_F32[scales[i] | (scales[i + nGroups] << 8)] * scaleMul;
    }
    const src = scales.subarray(2 * nGroups);
    const dst = new Uint8Array(data.buffer, codes * 4);
    if (dtype === 4) {
        const plane = n >> 3;
        const p2 = plane << 1;
        for (let i = 0; i < plane; i++) {
            const sign = src[i], lo = src[i + plane], hi = src[i + p2];
            const outBase = i << 2;
            const n0 = Q3_NIB_LUT[((sign & 1) << 2) | (lo & 1) | ((hi & 1) << 1)];
            const n1 = Q3_NIB_LUT[(((sign >> 1) & 1) << 2) | ((lo >> 1) & 1) | (((hi >> 1) & 1) << 1)];
            const n2 = Q3_NIB_LUT[(((sign >> 2) & 1) << 2) | ((lo >> 2) & 1) | (((hi >> 2) & 1) << 1)];
            const n3 = Q3_NIB_LUT[(((sign >> 3) & 1) << 2) | ((lo >> 3) & 1) | (((hi >> 3) & 1) << 1)];
            const n4 = Q3_NIB_LUT[(((sign >> 4) & 1) << 2) | ((lo >> 4) & 1) | (((hi >> 4) & 1) << 1)];
            const n5 = Q3_NIB_LUT[(((sign >> 5) & 1) << 2) | ((lo >> 5) & 1) | (((hi >> 5) & 1) << 1)];
            const n6 = Q3_NIB_LUT[(((sign >> 6) & 1) << 2) | ((lo >> 6) & 1) | (((hi >> 6) & 1) << 1)];
            const n7 = Q3_NIB_LUT[(((sign >> 7) & 1) << 2) | ((lo >> 7) & 1) | (((hi >> 7) & 1) << 1)];
            dst[outBase] = n0 | (n1 << 4);
            dst[outBase + 1] = n2 | (n3 << 4);
            dst[outBase + 2] = n4 | (n5 << 4);
            dst[outBase + 3] = n6 | (n7 << 4);
        }
    } else dst.set(src);
    return { data, mode: lut ? 2 : dtype === 2 ? 8 : 4, codes };
}
