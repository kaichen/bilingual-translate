// 仅在长段落二次确认英语、法语和俄语。各语言分别保留常用词和常见三元组。
import { readFileSync } from 'node:fs';

export const languages = ['en', 'fr', 'ru'];
export const width = 1024;

function id(term) {
    let h = 2166136261;
    for (const c of term) h = Math.imul(h ^ c.codePointAt(0), 16777619);
    return (h ^ h >>> 16) & 65535;
}

function terms(text, word, gram) {
    for (const token of text.toLowerCase().normalize('NFC').match(/\p{L}+/gu) ?? []) {
        word(token);
        const chars = Array.from(' ' + token + ' ');
        for (let i = 2; i < chars.length; i++) gram(chars[i - 2] + chars[i - 1] + chars[i]);
    }
}

export function fit(rows) {
    const counts = new Map(languages.map(lang => [lang, [new Map(), new Map()]]));
    const count = map => term => map.set(term, (map.get(term) ?? 0) + 1);
    for (const {text, lang} of rows) {
        const pair = counts.get(lang);
        if (pair) terms(text, count(pair[0]), count(pair[1]));
    }
    const data = new DataView(new ArrayBuffer(languages.length * width * 4));
    let offset = 0;
    for (const pair of counts.values()) {
        for (const freq of pair) {
            if (freq.size < width) throw new Error('训练词表不足');
            for (const [key] of [...freq].sort((a, b) => b[1] - a[1]).slice(0, width)) {
                data.setUint16(offset, id(key), true);
                offset += 2;
            }
        }
    }
    return new Uint8Array(data.buffer);
}

export function vocabulary(bytes = readFileSync('.agents/out/language-v2/vocabulary.bin')) {
    if (bytes.byteLength !== languages.length * width * 4) throw new Error('词表长度不符');
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tables = new Map();
    let offset = 0;
    for (const lang of languages) {
        const next = () => Array.from({length: width}, () => {
            const value = data.getUint16(offset, true);
            offset += 2;
            return value;
        });
        const words = next();
        tables.set(lang, [new Set(words), new Set(words.slice(0, 60)), new Set(next())]);
    }
    return (text, lang) => {
        const [words, common, trigrams] = tables.get(lang);
        let w = 0, f = 0, g = 0, n = 0, m = 0;
        terms(text, token => {
            const key = id(token);
            w += Number(words.has(key));
            f += Number(common.has(key));
            n++;
        }, gram => {
            g += Number(trigrams.has(id(gram)));
            m++;
        });
        return {words: w / (n || 1), frequent: f / (n || 1), grams: g / (m || 1)};
    };
}
