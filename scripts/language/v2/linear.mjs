import { readFileSync } from 'node:fs';
import { LANGS } from '../search/code.mjs';

export function tokens(text) {
    const clean = text.toLowerCase().normalize('NFC').replace(/[^\p{L}]+/gu, ' ').trim();
    if (!clean) return [];
    const chars = Array.from(' ' + clean + ' ', c => c.codePointAt(0));
    const ids = [];
    for (let i = 0; i < chars.length; i++) {
        let h = 2166136261;
        for (let j = i; j < Math.min(i + 4, chars.length); j++) {
            h = Math.imul(h ^ chars[j], 16777619);
            if (j > i || chars[j] !== 32) ids.push((h ^ h >>> 16) & 16383);
        }
    }
    for (const word of clean.split(' ')) {
        let h = 2246822519, n = 0;
        for (const c of word) {
            h = Math.imul(h ^ c.codePointAt(0), 16777619);
            n++;
        }
        if (n >= 2 && n <= 24) ids.push((h ^ h >>> 16) & 16383);
    }
    return ids;
}

export function linearClassifier(name = 'domain') {
    if (name !== 'domain' && name !== 'control') throw new Error('未知模型');
    const bytes = readFileSync('.agents/out/language-v2/' + name + '.bin');
    const n = 16384 * LANGS.length;
    if (bytes.length !== n + 8 * LANGS.length) throw new Error('线性权重长度不符');
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
    const table = new Int8Array(data, 0, n);
    const scale = new Float32Array(data, n, LANGS.length);
    const bias = new Float32Array(data, n + scale.byteLength);
    return (text, page, local) => {
        const ids = tokens(text);
        if (!ids.length) return { lang: undefined, nn: 0 };
        const scores = new Float64Array(LANGS.length);
        for (const id of ids) {
            const offset = id * LANGS.length;
            for (let i = 0; i < LANGS.length; i++) scores[i] += table[offset + i];
        }
        const norm = Math.sqrt(ids.length);
        let best = 0;
        for (let i = 0; i < LANGS.length; i++) {
            scores[i] = scores[i] * scale[i] / norm + bias[i];
            if (LANGS[i] === page) scores[i] += 0.1;
            if (LANGS[i] === local) scores[i] += 0.2;
            if (scores[i] > scores[best]) best = i;
        }
        return { lang: LANGS[best], scores, nn: 0 };
    };
}
