import assert from 'node:assert/strict';
import test from 'node:test';
import { primary } from '../language/v2/banks.mjs';
import { gates, rank, select } from './gates.mjs';

const base = {cases:2000, target:800, translate:1000, excluded:200, redundant:38, missed:14,
    outside:3, correct:1945, routed:0, p99Us:100};
const row = {...base, redundant:7, missed:4, correct:1986, routed:200, p99Us:999};
const all = item => Object.fromEntries(primary.map(key => [key, {...item}]));

test('分母与门槛使用原始计数，资源边界区分严格和包含等号', () => {
    const pass = (changes, size = 262144, time = 999.9) => gates({...row, ...changes}, base, size, time).release;
    assert.ok(pass({}));
    for (const change of [{missed:5}, {redundant:8}, {outside:4}, {routed:201}, {translate:0}]) assert.ok(!pass(change));
    assert.ok(!pass({}, 262145));
    assert.ok(!pass({}, 1, 1000));
    assert.equal(gates({...row, target:0, redundant:0}, base, 1, 999).same, null);
});

test('任一主来源失败不能由平均改善抵消，平衡最差同语率，flat 仅诊断', () => {
    const ref = all(base), best = all(row), weaker = all({...row, redundant:3, correct:1990});
    best.flat = {...base};
    weaker.wiki = {...row, redundant:8, correct:1985};
    const a = rank(best, ref, 65536), b = rank(weaker, ref, 65536);
    assert.ok(a.release && !b.release && b.qualified && b.accuracy > a.accuracy);
    assert.equal(select({b,a}), 'a');
    weaker.ui.missed = 5;
    assert.throws(() => select({b:rank(weaker, ref, 65536)}), /没有满足/);
    weaker.dom.translate--;
    assert.throws(() => rank(weaker, ref, 65536), /分母/);
});
