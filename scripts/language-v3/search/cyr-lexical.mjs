// 俄乌通用词频的双哈希统计；只纠偏已判为俄语或乌克兰语的文本。
import { readFileSync } from 'node:fs';
export const HALF = 6144, SIZE = HALF * 2;
export function hashes(word) {
    let a = 2166136261, b = 2246822519;
    for (const c of word.toLowerCase().normalize('NFC')) {
        const n = c.codePointAt(0);
        a = Math.imul(a ^ n, 16777619);
        b = Math.imul(b ^ n, 3266489917);
    }
    return [(a >>> 0) % HALF, HALF + (b >>> 0) % HALF];
}
export function create(bytes) {
    const source = bytes ?? readFileSync('.agents/out/language-v3/search/cyr-lexical.bin');
    if (!(source instanceof Uint8Array || source instanceof Int8Array) || source.byteLength !== SIZE)
        throw new Error('俄乌词频权重长度不符');
    const weights = new Int8Array(source.buffer, source.byteOffset, source.byteLength);
    return (text, result) => {
        if (!result || !['ru', 'uk'].includes(result.lang) || !Number.isFinite(result.signed))
            return result;
        const tokens = text.normalize('NFC').match(/\p{Script=Cyrillic}+/gu) ?? [];
        let sum = 0, used = 0;
        for (const token of tokens) {
            const [a, b] = hashes(token), u = weights[a], v = weights[b];
            // 两次散列同向才采纳，以降低冲突造成的单边误差。
            if (u * v > 0) {
                sum += (u + v) / 32;
                used++;
            }
        }
        if (!used)
            return result;
        const signed = result.signed + sum / Math.sqrt(used);
        return { ...result, signed, lang: signed >= 0 ? 'ru' : 'uk', margin: Math.abs(signed), nn: result.nn ?? 0 };
    };
}
