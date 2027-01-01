// 额外开发来源，独立于五个主验收组。只用来检查跨软件泛化。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../language/v2/banks.mjs';
import { isolated } from '../language/holdout.mjs';

export const ROOT = resolve(import.meta.dirname, '../../.agents/out/language-v3');

export function office(seed = 6201) {
    const bytes = readFileSync(resolve(ROOT, 'open/lo.jsonl'));
    assert.equal(hash(bytes), 'd9f9895563095a2873269aa3034070d801657c2691df7839e88e6ef6f700c725');
    const rows = bytes.toString().trimEnd().split('\n').map((s, i) => ({...JSON.parse(s), id: 'office-' + i}));
    return isolated(rows, 'office', seed);
}
