import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from './model.mjs';
import { features, SIZE } from './weights.mjs';
import { LANGS } from '../../language/search/code.mjs';

const scores = entries => Float64Array.from(LANGS, lang => entries[lang] ?? -10);

test('相邻双字只在同一文字片段内统计', () => {
    assert.equal(features('中文', 'han').length, 3);
    assert.equal(features('中 X 文', 'han').length, 2);
    assert.equal(features('Русский', 'han').length, 0);
    assert.ok(features('Русский', 'cyr').every(x => Number.isInteger(x) && x >= 0 && x < SIZE));
});

test('注入线性模型与统计权重，空文本不会调用分类器', () => {
    let calls = 0;
    const linear = () => {calls++; return {lang:'zh-Hans', scores:scores({'zh-Hans':4, ja:1}), nn:0};};
    const weights = new Int8Array(SIZE * 2);
    for (const id of features('中文', 'han')) weights[id] = 36;
    const base = create(linear, 'base');
    const han = create(linear, 'han-2', weights);
    assert.equal(han({text:'', to:'en', sources:[]}), false);
    assert.equal(calls, 0);
    const input = {text:'中文', to:'zh-Hans', sources:[]};
    assert.equal(base(input), true);
    assert.equal(han(input), false);
});

test('假名属于明确日语线索，统计表不覆盖它', () => {
    const linear = () => ({lang:'zh-Hans', scores:scores({'zh-Hans':8, ja:0}), nn:0});
    const han = create(linear, 'han-4', new Int8Array(SIZE * 2).fill(120));
    assert.equal(han({text:'文字です', to:'zh-Hans', sources:[]}), true);
    assert.equal(han({text:'文字です', to:'ja', sources:[]}), false);
});
