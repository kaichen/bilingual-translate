// 补充对照。按 Unicode 码点取 1–4 gram，累加 int8 嵌入后才还原浮点值。
import { readFileSync } from 'node:fs';
import { makeModel } from './search/common.mjs';

const labels = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk'];
const width = 12, buckets = 16384;

export function compactClassifier() {
    const bytes = readFileSync('.agents/out/language-v1/compact.bin');
    const n = width * buckets;
    if (bytes.length !== n + (width + width * labels.length + labels.length) * 4) {
        throw new Error('量化网络权重长度不符');
    }
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
    const table = new Int8Array(data, 0, n);
    const scale = new Float32Array(data, n, width);
    const projection = new Float32Array(data, n + width * 4, width * labels.length);
    const bias = new Float32Array(data, n + (width + projection.length) * 4);
    return function infer(text, page, local) {
        const cleaned = text.toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();
        if (!cleaned) return { lang: undefined, nn: 0 };
        const chars = Array.from(' ' + cleaned + ' ', ch => ch.codePointAt(0));
        const hidden = new Float64Array(width);
        let count = 0;
        for (let i = 0; i < chars.length; i++) {
            let hash = 2166136261;
            for (let j = i; j < Math.min(i + 4, chars.length); j++) {
                hash = Math.imul(hash ^ chars[j], 16777619);
                if (i === j && chars[j] === 32) continue;
                const offset = ((hash ^ (hash >>> 16)) & (buckets - 1)) * width;
                for (let k = 0; k < width; k++) hidden[k] += table[offset + k];
                count++;
            }
        }
        const norm = Math.sqrt(count);
        for (let k = 0; k < width; k++) hidden[k] = Math.tanh(hidden[k] * scale[k] / norm);
        let best = -Infinity, lang;
        for (const [i, label] of labels.entries()) {
            let score = bias[i];
            for (let k = 0; k < width; k++) score += hidden[k] * projection[k * labels.length + i];
            if (label === page) score += 0.1;
            if (label === local) score += 0.2;
            if (score > best) { best = score; lang = label; }
        }
        return { lang, nn: 1 };
    };
}

export function create() {
    return makeModel(compactClassifier());
}
