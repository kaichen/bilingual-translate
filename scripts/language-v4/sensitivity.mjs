// 诊断不同偏好在相同开放原文上的影响，不扩大样本量或改变正式种子。
import assert from 'node:assert/strict';
import { evaluate } from '../language/evaluate.mjs';
import { openCases } from '../language/v2/banks.mjs';
import { players, cut, editor, office } from '../language-v3/validation.mjs';
import { interfaces, dark } from './banks.mjs';
import { candidates, create, resources } from './pipeline.mjs';

const args = process.argv.slice(2);
assert.ok(args.length && args.every(k => Object.hasOwn(candidates, k)), '需要候选名');
const runners = args.map(name => [name, create(resources(candidates[name]), candidates[name])]);
const loaders = [seed => openCases('ui', seed), players, cut, editor, office, dark];
for (const [i, source] of interfaces.entries()) {
    for (let k = 0; k < 4; k++) {
        const seed = [4701, 6204, 6205, 6202, 6201, 6206][i] + k * 1000;
        const rows = loaders[i](seed);
        for (const [name, runner] of runners) {
            const {total} = evaluate(rows, runner).report;
            console.log(JSON.stringify({source, name, seed, ...total}));
        }
    }
}
