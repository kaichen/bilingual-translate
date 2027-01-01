import { makeModel, grams } from './common.mjs';
// 离线实验：字符统计识别与句子边界规则，扩展默认路径不依赖本文件。
import { readFileSync } from 'node:fs';
export const LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk'];
const N = 4096;

export function assess(text, page, local, weights) {
    const clean = text.toLowerCase().replace(/\s+/gu, ' ').trim();
    if (!/\p{L}/u.test(clean)) return undefined;
    const scores = new Float64Array(LANGS.length);
    grams(clean, h => {
        const idx = h % N;
        for (let k = 0; k < LANGS.length; k++) scores[k] += weights[k * N + idx];
    });
    // 上下文只作为弱先验，不能覆盖清晰的文字证据。
    for (const [hint, bonus] of [[page, 10], [local, 20]]) {
        const index = LANGS.indexOf(hint);
        if (index >= 0) scores[index] += bonus;
    }
    let best = 0;
    for (let k = 1; k < LANGS.length; k++) if (scores[k] > scores[best]) best = k;
    let second = -Infinity;
    for (let k = 0; k < LANGS.length; k++) if (k !== best && scores[k] > second) second = scores[k];
    const count = Math.max(1, clean.length * 2 - 3);
    return {lang: LANGS[best], margin: (scores[best] - second) / count, scores};
}

export function classify(text, page, local, weights) {
    return assess(text, page, local, weights)?.lang;
}


export function loadWeights() {
    const weights = new Int8Array(readFileSync('.agents/out/language-v1/search/code.bin'));
    if (weights.length !== LANGS.length * N) throw new Error('统计权重长度不正确');
    return weights;
}

export function create(api, name = 'code') {
    const weights = loadWeights();
    return makeModel((text, page, local) => ({lang: classify(text, page, local, weights), nn: 0}));
}
