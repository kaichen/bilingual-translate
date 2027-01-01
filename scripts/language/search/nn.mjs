import { makeModel, grams } from './common.mjs';
// 离线实验：小型字符散列神经网络。
import { readFileSync } from 'node:fs';
const LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk'];
const N = 1024;

export function classify(text, page, local, weights) {
    const clean = text.toLowerCase().replace(/\s+/gu, ' ').trim();
    if (!/\p{L}/u.test(clean)) return undefined;
    const x = new Float32Array(N);
    let count = 0;
    grams(clean, h => { x[h % N]++; count++; });
    const hidden = new Float32Array(24), scale = Math.sqrt(Math.max(1, count));
    for (let j = 0; j < 24; j++) {
        let v = weights[N * 24 + j];
        for (let i = 0; i < N; i++) if (x[i]) v += x[i] / scale * weights[i * 24 + j];
        hidden[j] = Math.tanh(v);
    }
    const offset = N * 24 + 24, bias = offset + 24 * LANGS.length;
    let best = 0, bestScore = -Infinity;
    for (let k = 0; k < LANGS.length; k++) {
        let v = weights[bias + k];
        for (let j = 0; j < 24; j++) v += hidden[j] * weights[offset + j * LANGS.length + k];
        if (LANGS[k] === page) v += 0.1;
        if (LANGS[k] === local) v += 0.2;
        if (v > bestScore) { best = k; bestScore = v; }
    }
    return LANGS[best];
}


export function loadWeights() {
    const bytes = readFileSync('.agents/out/language-v1/search/nn.bin');
    if (bytes.length !== (N * 24 + 24 + 24 * LANGS.length + LANGS.length) * 4) throw new Error('神经网络权重长度不正确');
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export function create(api, name = 'nn') {
    const weights = loadWeights();
    return makeModel((text, page, local) => ({lang: classify(text, page, local, weights), nn: 1}));
}
