// 与盲测同快照，仅使用独立开放项目和独立文章，诊断迁移风险。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isolated } from '../language/holdout.mjs';
import { baseline, production } from '../language/evaluate.mjs';
import { hash } from '../language/v2/banks.mjs';
import { study } from '../language-v3/compare.mjs';
import { root } from './banks.mjs';
import { candidates, create, resources } from './pipeline.mjs';

const checks = {
    known: '18176274569fbfec91945529968b14cb667dc21c460cdcc4de2bccf8cb372cc3',
    other: '830aa0fb9fad1de9a9b1b2769210b11f28dae0afb892895138323d95259b78cc',
};
export function articles(set, offset = 0) {
    assert.ok(Object.hasOwn(checks, set));
    const data = readFileSync(resolve(root, 'open/' + set + '.jsonl'));
    assert.equal(hash(data), checks[set]);
    const rows = data.toString().trimEnd().split('\n').map(s => JSON.parse(s));
    return isolated(rows, set, (set === 'known' ? 6301 : 6302) + offset);
}

if (import.meta.main) {
    const names = process.argv.slice(2);
    assert.ok(names.length && names.every(k => Object.hasOwn(candidates, k)), '需要候选名');
    const original = baseline(await production('utils/common.ts'));
    for (const key of Object.keys(checks)) {
        const rows = articles(key);
        const base = study(rows, original);
        console.log(JSON.stringify({key, name: 'B0', ...base.total}));
        for (const name of names) {
            const config = candidates[name];
            const {total} = study(rows, create(resources(config), config), base.outcomes);
            console.log(JSON.stringify({key, name, ...total}));
        }
    }
}
