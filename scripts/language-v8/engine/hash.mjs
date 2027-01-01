// 共享 FNV-1a 32-bit 哈希（与 Python 训练端逐 bit 一致）

export const FNV_OFFSET = 2166136261;
export const WORD_OFFSET = 2246822519;
export const FNV_PRIME = 16777619;

/** 32-bit avalanche 混合 */
export function mixHash(h) {
    return (h ^ (h >>> 16)) >>> 0;
}

/** 对码点缓冲 [start, end) 计算 FNV-1a 32-bit 哈希 */
export function hashCodePoints(buf, start, end, seed = FNV_OFFSET) {
    let h = seed >>> 0;
    for (let i = start; i < end; i++) {
        h = Math.imul(h ^ buf[i], FNV_PRIME);
    }
    return h >>> 0;
}

/** 对码点缓冲 [start, end) 计算桶索引 */
export function hashBucket(buf, start, end, mask, seed = FNV_OFFSET) {
    return mixHash(hashCodePoints(buf, start, end, seed)) & mask;
}

/** 对 JS 字符串按 Unicode 码点计算 FNV-1a 32-bit 哈希（测试/对齐校验用） */
export function hashString(str, seed = FNV_OFFSET) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; ) {
        const cp = str.codePointAt(i);
        h = Math.imul(h ^ cp, FNV_PRIME);
        i += cp > 0xffff ? 2 : 1;
    }
    return h >>> 0;
}
