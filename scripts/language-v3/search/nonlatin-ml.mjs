// 两组轻量 logistic 判别器；0 次 NN 前向。
import { readFileSync } from 'node:fs';
import { features, SIZE } from './chargram.mjs';
export function create(supplied) {
    const bytes = supplied ?? readFileSync('.agents/out/language-v3/search/nonlatin-ml.bin');
    if (bytes.length !== SIZE * 2 + 16)
        throw new Error('非拉丁权重长度不符');
    const signed = new Int8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + SIZE * 2));
    const metadata = new DataView(bytes.buffer, bytes.byteOffset + SIZE * 2, 16);
    const scales = [metadata.getFloat32(0, true), metadata.getFloat32(4, true)];
    const bias = [metadata.getFloat32(8, true), metadata.getFloat32(12, true)];
    return (text, page, local) => {
        const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
        const kana = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
        const hangul = (text.match(/\p{Script=Hangul}/gu) ?? []).length;
        const cyr = (text.match(/\p{Script=Cyrillic}/gu) ?? []).length;
        const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
        const unknown = (text.match(/[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}\P{L}]/gu) ?? []).length;
        if (unknown || ((han + kana + hangul + cyr) * 2 < latin))
            return { lang: undefined, margin: 0, nn: 0 };
        if (kana && !hangul && !cyr)
            return { lang: 'ja', margin: Infinity, nn: 0 };
        if (hangul && !kana && !cyr)
            return { lang: 'ko', margin: Infinity, nn: 0 };
        let script, pair;
        if (han && !kana && !hangul && !cyr) {
            script = 'han';
            pair = 0;
        }
        else if (cyr && !han && !kana && !hangul) {
            const chars = text.match(/\p{Script=Cyrillic}/gu) ?? [];
            if (chars.some(c => !/[А-Яа-яЁёІіЇїЄєҐґ]/u.test(c)))
                return { lang: undefined, margin: 0, nn: 0 };
            script = 'cyr';
            pair = 1;
        }
        else
            return { lang: undefined, margin: 0, nn: 0 };
        const ids = features(text, script);
        const sum = ids.reduce((value, i) => value + signed[pair * SIZE + i], 0);
        const score = bias[pair] + sum * scales[pair] / Math.sqrt(ids.length);
        return { lang: pair === 0 ? (score >= 0 ? 'zh-Hans' : 'ja') : (score >= 0 ? 'ru' : 'uk'), margin: Math.abs(score), signed: score, nn: 0 };
    };
}
