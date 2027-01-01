import { classes, hashWord, latin, words } from './latin.mjs';

// 26 位键。前 10 位定位桶，桶内按低 16 位查找。每条仅存 2 字节键和 1 字节分布编号。
export const buckets = 1024, codes = 256;
export const header = (buckets + 1) * 2 + classes * codes;
export const key = word => hashWord(word) & (buckets * 65536 - 1);

export function lexicon(bytes) {
    const size = (bytes.byteLength - header) / 3;
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const index = bin => data.getUint16(bin * 2, true);
    if (!Number.isInteger(size) || size < 0 || index(buckets) !== size) throw new RangeError('词表长度不符');
    const profiles = Array.from({length: codes}, (_, i) => {
        const start = (buckets + 1) * 2 + i * classes;
        return bytes.subarray(start, start + classes);
    });
    return word => {
        const hash = key(word), bin = hash >>> 16, suffix = hash & 65535;
        let left = index(bin), right = index(bin + 1);
        while (left < right) {
            const mid = (left + right) >>> 1;
            const offset = header + mid * 3;
            const stored = data.getUint16(offset, true);
            if (stored === suffix) return profiles[bytes[offset + 2]];
            if (stored < suffix) left = mid + 1;
            else right = mid;
        }
    };
}

// 词频只能给分类输入提供证据，不改变输出区间。覆盖率用于长段落的未知语言检查。
export function scoreLatin(text, infer, lookup, weight = 1, englishBias = 0) {
    const tokens = words(text);
    if (!tokens.length) return {};
    const scores = infer(tokens);
    const penalty = weight / (16 * Math.sqrt(tokens.length));
    const matches = new Uint32Array(classes);
    let known = false;
    scores[0] += englishBias;
    for (const word of tokens) {
        const costs = lookup?.(word);
        if (!costs) continue;
        known = true;
        for (let k = 0; k < classes; k++) {
            scores[k] -= costs[k] * penalty;
            if (costs[k] <= 19) matches[k]++;
        }
    }
    const first = Math.max(...scores), k = scores.indexOf(first);
    let second = -Infinity;
    for (let i = 0; i < classes; i++) if (i !== k) second = Math.max(second, scores[i]);
    return {lang: latin[k], scores, margin: first - second, coverage: matches[k] / tokens.length, known};
}

// 只复核分差小的短句。代价的单位是 1/16，既看整句，也看最能区分语种的词。
export function supportsTarget(text, lookup, target) {
    const tokens = words(text);
    let cost = 0, strongest = 0, winner = -1;
    for (const token of tokens) {
        const costs = lookup(token);
        if (!costs) {
            cost = Infinity;
            continue;
        }
        cost += costs[target];
        const [first, second] = Uint8Array.from(costs).sort();
        const gap = second - first;
        if (gap > strongest) {
            strongest = gap;
            winner = costs.indexOf(first);
        } else if (gap === strongest && costs.indexOf(first) !== winner) winner = -1;
    }
    return tokens.length > 0 && (cost <= 32 * tokens.length || (strongest >= 96 && winner === target));
}
