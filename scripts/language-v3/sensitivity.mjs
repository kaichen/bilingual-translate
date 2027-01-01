// 相同开放原文，改变用户偏好和混排配对。只计波动范围，不参与冻结选型。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluate } from '../language/evaluate.mjs';
import { isolated } from '../language/holdout.mjs';
import { ROOT, hash, mixedDom, primary } from '../language/v2/banks.mjs';
import { withDom } from '../language/v2/dom-fixture.mjs';
import splits from '../language/v2/splits.json' with {type: 'json'};
import { create } from './pipeline.mjs';
import { variants } from './variants.mjs';

const banks = {};
for (const name of primary.slice(0, 4)) {
    const data = readFileSync(resolve(ROOT, 'open', name + '.jsonl'));
    assert.equal(hash(data), splits.open[name].sha256);
    banks[name] = data.toString().trimEnd().split('\n').map(line => JSON.parse(line));
}

const names = process.argv.slice(2);
assert.ok(names.length && names.every(name => Object.hasOwn(variants, name)), '请提供至少一个已注册候选');
const runners = names.map(name => [name, create(undefined, variants[name])]);
await withDom(api => {
    for (let i = 0; i < 8; i++) {
        const start = 4701 + i * 1000;
        for (const [index, source] of primary.entries()) {
            const seed = start + index;
            const rows = source === 'dom' ? mixedDom(api, banks, seed).dom : isolated(banks[source], source, seed);
            for (const [name, runner] of runners) {
                const {total} = evaluate(rows, runner).report;
                console.log(JSON.stringify({name, source, seed, ...total}));
            }
        }
    }
});
