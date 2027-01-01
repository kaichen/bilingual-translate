import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from './short.mjs';
import { LANGS } from '../../search/code.mjs';

const scores = values => Float64Array.from(LANGS, lang => values[lang] ?? -10);

test('仅在高置信模型一致时撤销送译，并计入实际网络前向', () => {
    const linear = () => ({lang:'en', scores:scores({en:4, fr:0}), nn:0});
    const tiny = () => ({lang:'en', scores:scores({en:8, fr:0}), nn:1});
    const input = {text:'Hello', to:'en', sources:[], hints:[], slots:[{start:0,end:5}]};
    const baseline = create({}, 'safe8', {linear});
    const model = create({}, 'nn', {linear, tiny});
    assert.deepEqual(baseline.predict(input), {ranges:[[0,5]], nn:0});
    assert.deepEqual(model.predict(input), {ranges:[], nn:1});
});

test('模型不一致时保留送译；未知候选不加载权重', () => {
    const linear = () => ({lang:'en', scores:scores({en:4, fr:0}), nn:0});
    const tiny = () => ({lang:'fr', scores:scores({en:0, fr:8}), nn:1});
    const model = create({}, 'nn', {linear, tiny});
    assert.deepEqual(model.predict({text:'Hello', to:'en', sources:[], hints:[]}), {ranges:[[0,5]], nn:1});
    assert.throws(() => create({}, 'other', {linear}), /未知候选/);
});
