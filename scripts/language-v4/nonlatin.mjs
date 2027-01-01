// 西里尔单字、双字表中的零不占空间。三字与汉字表按原偏移读取，不在内存中展开。
import { SIZE, features } from '../language-v3/search/chargram.mjs';
import { scripts } from '../language-v3/evidence.mjs';

const sparse = 12288;
const dense = 2 * SIZE - sparse;
const base = 0x4e00;
export const tableSize = (0xa000 - base) / 4;

// 每项由两个汉字偏移和一位方向组成。按原表二分，避免运行时展开词表。
export const pairId = (a, b) => (a - base) * 32768 + b - base;

export function pairEvidence(bytes) {
    if (bytes.byteLength % 4) throw new Error('双字表长度不符');
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return text => {
        let previous, sum = 0;
        for (const ch of text) {
            const current = ch.charCodeAt(0);
            if (current < base || current >= 0xa000) {
                previous = undefined;
                continue;
            }
            if (previous !== undefined) {
                const key = pairId(previous, current);
                let lo = 0, hi = data.byteLength / 4;
                while (lo < hi) {
                    const mid = (lo + hi) >>> 1, entry = data.getUint32(4 * mid, true);
                    const id = entry >>> 1;
                    if (id === key) {
                        sum += entry & 1 ? 1 : -1;
                        break;
                    }
                    if (id < key) lo = mid + 1;
                    else hi = mid;
                }
            }
            previous = current;
        }
        return Math.sign(sum);
    };
}

export function pack(original) {
    if (original.length !== SIZE * 2 + 16) throw new Error('非拉丁权重长度不符');
    const entries = [];
    for (let i = 0; i < sparse; i++) {
        const value = original[SIZE + i];
        if (value) entries.push(i & 255, i >>> 8, value);
    }
    const result = new Uint8Array(dense + entries.length + 16);
    result.set(original.subarray(0, SIZE));
    result.set(original.subarray(SIZE + sparse, SIZE * 2), SIZE);
    result.set(entries, dense);
    result.set(original.subarray(SIZE * 2), dense + entries.length);
    return result;
}

export function unpack(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = (bytes.length - dense - 16) / 3;
    if (!Number.isInteger(size) || size < 0) throw new Error('稀疏表长度不符');
    return (pair, id) => {
        if (!pair) return view.getInt8(id);
        if (id >= sparse) return view.getInt8(SIZE + id - sparse);
        let lo = 0, hi = size;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1, offset = dense + mid * 3;
            const n = view.getUint16(offset, true);
            if (id === n) return view.getInt8(offset + 2);
            if (id < n) hi = mid;
            else lo = mid + 1;
        }
        return 0;
    };
}

export function classify(bytes) {
    const weight = unpack(bytes);
    const meta = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 16, 16);
    const unknown = {lang: undefined, margin: 0, nn: 0};
    return text => {
        const {han, kana, hangul, cyr, lat} = scripts(text);
        if ((han + kana + hangul + cyr) * 2 < lat ||
            /[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}\P{L}]/u.test(text)) return unknown;
        if (kana && !hangul && !cyr) return {lang: 'ja', margin: 64, nn: 0};
        if (hangul && !kana && !cyr) return {lang: 'ko', margin: 64, nn: 0};
        if (kana || hangul || !!han === !!cyr ||
            (cyr && /(?=\p{Script=Cyrillic})[^А-Яа-яЁёІіЇїЄєҐґ]/u.test(text))) return unknown;
        const ids = features(text, han ? 'han' : 'cyr');
        const pair = Number(!han);
        const sum = ids.reduce((n, i) => n + weight(pair, i), 0);
        const signed = meta.getFloat32(8 + pair * 4, true) + sum * meta.getFloat32(pair * 4, true) /
            Math.sqrt(ids.length) + (han ? 2 : 0);
        const lang = han ? signed >= 0 ? 'zh-Hans' : 'ja' : signed >= 0 ? 'ru' : 'uk';
        return {lang, signed, margin: Math.abs(signed), nn: 0};
    };
}

// 只在短标题触发。统计每个汉字出现在整份通用词表中的相对频率，不限于单字词。
export function evidence(text, table) {
    if (/[.!?。！？…]/u.test(text)) return 0;
    let count = 0, sum = 0;
    for (const ch of text) {
        const i = ch.codePointAt(0) - base;
        if (i < 0 || i >= 4 * tableSize) continue;
        if (++count > 12) return 0;
        const tag = (table[i >>> 2] >>> (2 * (i & 3))) & 3;
        sum += tag === 1 ? 1 : tag === 2 ? -1 : 0;
    }
    return Math.sign(sum);
}
