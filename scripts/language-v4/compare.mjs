// 开放集比较。只有正式 select 入口可写入冻结记录。
import assert from 'node:assert/strict';
import { production } from '../language/evaluate.mjs';
import { choose, manifest } from './experiment.mjs';

const snapshot = manifest(), names = process.argv.slice(2);
assert.ok(names.length && names.every(name => Object.hasOwn(snapshot.registry, name)), '需要候选名');
const result = await choose(await production('utils/common.ts'), 'open', snapshot, names);
console.log('来源 漏译/同语多送/范围外/整例正确/NN路由');
console.log('候选', ['regional', ...names].join(' '));
for (const [source, rows] of Object.entries(result.inputs)) {
    const result = ['regional', ...names].map(name => {
        const [correct, missed, redundant, outside, routed] = rows.counts[name];
        return [missed, redundant, outside, correct, routed].join('/');
    });
    console.log(source, ...result);
}
console.log(JSON.stringify({winner: result.winner, ranks: result.ranks, regression: result.regression}));
