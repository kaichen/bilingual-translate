// 补充对照。按 Unicode 码点取 1–4 gram，累加 int8 嵌入后才还原浮点值。
import { readFileSync } from 'node:fs';
import { makeModel } from './search/common.mjs';
import { LANGS as labels } from './search/code.mjs';

export function compactClassifier(name = 'compact') {
    if (!['compact', 'wide-linear', 'tiny'].includes(name)) throw new Error('未知量化候选 ' + name);
    const linear = name === 'wide-linear';
    const buckets = name === 'tiny' ? 8192 : 16384;
    const width = linear ? labels.length : name === 'tiny' ? 8 : 12;
    const projectionSize = linear ? 0 : width * labels.length;
    const bytes = readFileSync('.agents/out/language-v1/' + name + '.bin');
    const n = width * buckets;
    if (bytes.length !== n + (width + projectionSize + labels.length) * 4) {
        throw new Error('量化权重长度不符');
    }
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
    const table = new Int8Array(data, 0, n);
    const scale = new Float32Array(data, n, width);
    const projection = new Float32Array(data, n + width * 4, projectionSize);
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
        for (let k = 0; k < width; k++) {
            const pooled = hidden[k] * scale[k] / norm;
            hidden[k] = linear ? pooled : Math.tanh(pooled);
        }
        const scores = new Float64Array(labels.length);
        let best = -Infinity, lang;
        for (const [i, label] of labels.entries()) {
            let score = bias[i];
            if (linear) score += hidden[i];
            else for (let k = 0; k < width; k++) score += hidden[k] * projection[k * labels.length + i];
            if (label === page) score += 0.1;
            if (label === local) score += 0.2;
            scores[i] = score;
            if (score > best) { best = score; lang = label; }
        }
        return { lang, scores, nn: Number(!linear) };
    };
}

export function create(api, name = 'compact') {
    return makeModel(compactClassifier(name));
}
