import assert from 'node:assert/strict';
import test from 'node:test';
import { primary } from './banks.mjs';
import { choose, recallPass } from './experiment.mjs';

test('0.5% 为严格上界，禁止用空样本或大来源冲淡失败', () => {
    assert.equal(recallPass({missed:20, translate:4000}), false);
    assert.equal(recallPass({missed:20, translate:4001}), true);
    assert.equal(recallPass({missed:0, translate:0}), false);
    const clean = {cases:500, correct:495, translate:400, missed:1, redundant:3, outside:1, nnCalls:0};
    const scores = Object.fromEntries(primary.map(name => [name, {
        B0:{...clean, redundant:4}, small:{...clean}, large:{...clean, correct:498, missed:0, redundant:1},
    }]));
    const sizes = {small:1000, large:2000};
    assert.equal(choose(scores, sizes), 'large');
    scores.unknown.large.missed = 2;
    assert.equal(choose(scores, sizes), 'small');
    scores.dom.small.outside++;
    assert.throws(() => choose(scores, sizes), /没有满足/);
});

test('达标方案按每个来源等权，平分优先少漏译、少调用和小模型', () => {
    const row = {cases:1000, correct:980, translate:800, missed:3, redundant:12, outside:5, nnCalls:0};
    const scores = Object.fromEntries(primary.map(name => [name, {B0:row, a:{...row}, b:{...row}}]));
    const sizes = {a:1200, b:1000};
    assert.equal(choose(scores, sizes), 'b');
    scores.dom.b.nnCalls++;
    assert.equal(choose(scores, sizes), 'a');
    scores.dom.b.missed--;
    assert.equal(choose(scores, sizes), 'b');
    scores.ui.a.correct += 2;
    scores.wiki.a = {...row, cases:10000, correct:9790};
    scores.wiki.b = {...row, cases:10000, correct:9800};
    assert.equal(choose(scores, sizes), 'a');
});
