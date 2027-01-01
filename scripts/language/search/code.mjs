// 离线实验：字符统计识别与句子边界规则，扩展默认路径不依赖本文件。
import { readFileSync } from 'node:fs';
const LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk'];
const N = 4096;

function classify(text, page, local, weights) {
    const clean = text.toLowerCase().replace(/\s+/gu, ' ').trim();
    if (!/\p{L}/u.test(clean)) return undefined;
    const scores = new Float64Array(LANGS.length);
    for (const n of [2, 3]) for (let i = 0; i <= clean.length - n; i++) {
        let h = 2166136261;
        for (let j = i; j < i + n; j++) {
            const code = clean.charCodeAt(j);
            h = Math.imul(h ^ (code & 255), 16777619);
            h = Math.imul(h ^ (code >>> 8), 16777619);
        }
        const idx = (h >>> 0) % N;
        for (let k = 0; k < LANGS.length; k++) scores[k] += weights[k * N + idx];
    }
    // 上下文只作为弱先验，不能覆盖清晰的文字证据。
    for (const [hint, bonus] of [[page, 10], [local, 20]]) {
        const index = LANGS.indexOf(hint);
        if (index >= 0) scores[index] += bonus;
    }
    let best = 0;
    for (let k = 1; k < LANGS.length; k++) if (scores[k] > scores[best]) best = k;
    return LANGS[best];
}

function boundaries(text, hints) {
    const cuts = new Set([0, text.length]);
    for (const h of hints) { cuts.add(h.start); cuts.add(h.end); }
    // 句终标点和换行是通用文本边界；保留标点在前一段。
    for (const m of text.matchAll(/[。！？!?\n]+\s*|\.\s+(?=\p{Lu})/gu)) {
        const at = m.index + m[0].length;
        if (at < text.length) cuts.add(at);
    }
    // 相邻不同文字体系的完整片段可独立处理，避免把短品牌名拆出来。
    for (const m of text.matchAll(/(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,})(?=[A-Za-z]{4,})|(?:[A-Za-z]{4,})(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,})/gu)) {
        cuts.add(m.index + m[0].length);
    }
    return [...cuts].sort((a, b) => a - b);
}

export function create(api, name = 'code') {
    const weights = new Int8Array(readFileSync('.agents/out/language-v1/search/code.bin'));
    if (weights.length !== LANGS.length * N) throw new Error('统计权重长度不正确');
    return {
        identify({text, page, local}) { return classify(text, page, local, weights); },
        predict({text, to, sources, page, local, hints}) {
            const cuts = boundaries(text, hints), ranges = [];
            for (let i = 0; i + 1 < cuts.length; i++) {
                const start = cuts[i], end = cuts[i + 1], part = text.slice(start, end);
                if (!/\p{L}/u.test(part)) continue;
                const hint = hints.find(h => h.start <= start && h.end >= end)?.lang;
                const lang = classify(part, page, hint ?? local, weights);
                if (lang !== to && (!sources.length || sources.includes(lang))) ranges.push([start, end]);
            }
            return {ranges, nn: 0};
        },
    };
}
