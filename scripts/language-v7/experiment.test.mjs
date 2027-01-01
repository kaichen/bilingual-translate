import assert from 'node:assert/strict';
import test from 'node:test';
import { example } from '../language/generator.mjs';
import { confirm, compare } from './experiment.mjs';

test('按同一段落对照去掉邻段的决策，分别保留两个门槛判定', () => {
    const text = 'La salle des archives.';
    const sample = example('ref', 'wiki', [{id: 'a', lang: 'fr', text}], {to: 'fr'});
    sample.input.neighbors = Object.freeze(['Premier paragraphe.', 'Deuxième paragraphe.']);
    const other = example('tail', 'wiki', [{id: 'b', lang: 'en', text: 'Welcome.'}], {to: 'fr'});
    const all = {predict({text}) { return {ranges: [[0, text.length]], nn: 0}; }};
    const use = {predict(input) {
        assert.ok(!('id' in input || 'expected' in input || 'origins' in input));
        return input.neighbors?.length ? {ranges: [], nn: 0} : all.predict(input);
    }};
    const result = compare([sample, other], {B0: all}, use, 'context', 120);
    assert.deepEqual(result.coverage, [1, 0, 1]);
    assert.equal(result.scores.context.vsPlain.fixed, 1);
    assert.equal(result.scores.context.vsPlain.regressed, 0);
    assert.equal(result.scores.plain.target, result.scores.context.target);
    assert.equal(result.scores.plain.translate, result.scores.context.translate);
    assert.equal(result.isolated.release, false);
    assert.equal(result.release, true);
});

test('上轮通过只能复核同一输入、代码与权重，上轮失败不能只改名', () => {
    const slot = {options: {contextMode: 'pair'}, keys: ['a'], bytes: 10};
    const frozen = {wave: 'j', winner: 'old', registry: {old: slot}, weights: {a: 'same'}};
    const next = {...frozen, wave: 'k'};
    assert.throws(() => confirm({release: false, frozen}, {...next, winner: 'new', registry: {new: slot}}));
    confirm({release: true, frozen}, next);
    for (const patch of [{weights: {a: 'different'}}, {sources: 'new'}, {regression: 0}]) {
        assert.throws(() => confirm({release: true, frozen}, {...next, ...patch}));
    }
});
