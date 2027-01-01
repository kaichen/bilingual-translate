import assert from 'node:assert/strict';
import test from 'node:test';
import { LANGUAGES, example } from '../language/generator.mjs';
import { primary } from '../language/v2/banks.mjs';
import { interfaces } from '../language-v4/banks.mjs';
import { names, rank, rotate } from './rank.mjs';

test('轮换只更换目标语言，不改变上下文、不向模型传递项目、语种或页码', () => {
    const row = example('reference', 'wiki', [{id: 'p1', lang: 'fr', text: 'Texte.'}],
        {to: 'en', sources: ['de'], page: 'ru'});
    row.input.neighbors = ['first', 'second'];
    const seen = [];
    const result = rotate([row], {predict(input) {
        seen.push(input.to);
        assert.deepEqual(input.neighbors, row.input.neighbors);
        assert.deepEqual(input.sources, []);
        assert.deepEqual(input.hints, []);
        assert.equal(input.page, undefined);
        assert.equal(input.local, undefined);
        assert.ok(!('lang' in input || 'origins' in input || 'id' in input));
        return {ranges: input.to === 'fr' ? [] : [[0, input.text.length]], nn: 0};
    }});
    assert.deepEqual(seen, LANGUAGES);
    assert.deepEqual([result.translate, result.target, result.missed, result.redundant], [5, 1, 0, 0]);
});


test('开放组保持同一分母，恰好压线也算超限，不能抵消其他来源的失败', () => {
    const sample = {cases: 300, correct: 300, translate: 200, target: 100, excluded: 0,
        missed: 0, redundant: 0, outside: 0, routed: 0, p99Us: 20};
    const rows = Object.fromEntries([...primary, ...interfaces, ...names].map(k => [k, sample]));
    rows.legacy = {regression: 320};
    const measure = patch => rank({...rows, known: {...sample, ...patch}}, rows, rows, 262144, 'test');
    assert.equal(measure({}).failed, 0);
    assert.equal(measure({missed: 1}).failed, 1);
    assert.equal(measure({redundant: 1}).worst, 1);
    assert.equal(measure({routed: 31}).qualified, false);
    assert.throws(() => measure({translate: 201}));
    assert.throws(() => measure({p99Us: 1000}));
    const varied = rank(rows, rows, {...rows, other: {...sample, missed: 3}}, 200);
    assert.equal(varied.worst, 3);
});
