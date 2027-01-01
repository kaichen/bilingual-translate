// 额外开发来源，独立于五个主验收组。只用来检查跨软件泛化。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../language/v2/banks.mjs';
import { isolated } from '../language/holdout.mjs';

export const ROOT = resolve(import.meta.dirname, '../../.agents/out/language-v3');

function diagnostic(name, file, digest, seed) {
    const bytes = readFileSync(resolve(ROOT, 'open', file));
    assert.equal(hash(bytes), digest);
    const rows = bytes.toString().trimEnd().split('\n').map((s, i) => ({...JSON.parse(s), id: name + '-' + i}));
    return isolated(rows, name, seed);
}

export function office(seed = 6201) {
    return diagnostic('office', 'lo.jsonl', 'd9f9895563095a2873269aa3034070d801657c2691df7839e88e6ef6f700c725', seed);
}

export function editor(seed = 6202) {
    return diagnostic('editor', 'editor.jsonl', 'b1c9763c7370727eee5f8160c0dcdae5009f77bc7ad70569f1509392de35b3e6', seed);
}

export function extended(seed = 6203) {
    return diagnostic('extended', 'extended.jsonl', '7ee3e0f3c4198a846fdf81e5793978dac13b637a2546071fac3a5e4c01c34b57', seed);
}

export function players(seed = 6204) {
    return diagnostic('players', 'players.jsonl', '90a5a9dc8f40011fb9da225f12fe632cea64c60048f0fcf0495e814e00968b10', seed);
}

export function cut(seed = 6205) {
    return diagnostic('cut', 'cut.jsonl', 'e2b748a4663b6bfcb52c823308139eb427f139e9d45d83e91336c81f2b954a48', seed);
}
