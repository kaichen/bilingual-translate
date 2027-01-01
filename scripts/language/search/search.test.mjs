import test from 'node:test';
import assert from 'node:assert/strict';
import { makeModel, grams } from './common.mjs';
import { split } from './split.mjs';

test('混合语言按 UTF-16 区间和来源列表送译，计入实际前向次数', () => {
    const text = '🧭中文说明。Hello world.';
    const start = text.indexOf('Hello');
    const model = makeModel(part => ({lang: /[\p{Script=Han}]/u.test(part) ? 'zh-Hans' : 'en', nn: 1}));
    assert.deepEqual(model.predict({text, to: 'zh-Hans', sources: ['en'], hints: [], page: undefined}),
        {ranges: [[start, text.length]], nn: 2});
});

test('对完整子句切分，技术术语前缀仍属于同一句', () => {
    const text = 'This is a complete sentence — 这是一整句中文。';
    assert.equal(split(text, [], 'sentences').length, 3);
    const technical = 'React Server Components — 这是一整句中文。';
    assert.deepEqual(split(technical, [], 'sentences'), [0, technical.length]);
});

test('字符窗口按 UTF-16 码元构造，可重放代理对字符', () => {
    const values = [];
    grams('a😀b', value => values.push(value));
    assert.deepEqual(values, [4234504857, 3007978922, 222242969, 2408993247, 3341256456]);
});

test('正文语言证据忽略少量句内术语，但保留原始送译位置', async () => {
    const { evidence } = await import('./evidence.mjs');
    const text = '这段中文使用 React Server Components 作为示例。';
    assert.ok(!evidence(text).includes('React'));
    const model = makeModel(part => ({lang: /\p{Script=Han}/u.test(evidence(part)) ? 'zh-Hans' : 'en', nn: 0}),
        (input, hints) => split(input, hints, 'refined'));
    assert.deepEqual(model.predict({text, to: 'en', sources: [], hints: []}), {ranges: [[0, text.length]], nn: 0});
    assert.equal(evidence('A full English sentence without other scripts.'), 'A full English sentence without other scripts.');
});

test('未知候选和无效阈值在加载权重前拒绝', async () => {
    const { create } = await import('./model.mjs');
    for (const name of ['unknown', 'compact-script-0', 'compact-script-NaN', 'compact-script--1']) {
        assert.throws(() => create({}, name), /未知候选或无效阈值/);
    }
});
