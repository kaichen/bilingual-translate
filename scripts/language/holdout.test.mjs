import test from 'node:test';
import assert from 'node:assert/strict';
import { isolated, neighbors } from './holdout.mjs';
import { grade } from './evaluate.mjs';

test('未见来源移除页面与局部提示，保留语种真值供评分', () => {
    const rows = [{id: 'a', group: 'a', text: 'Добрий вечір', lang: 'uk'}];
    const [row] = isolated(rows, 'unseen', 9305);
    assert.deepEqual([row.input.page, row.input.local, row.input.hints], [undefined, undefined, []]);
    assert.equal(row.expected[0].lang, 'uk');
});

test('只配对原文档相邻且应有相反动作的片段，显式边界不含语种', () => {
    const rows = [
        {id: 'ts/1/0', group: 'ts/1', text: 'Hello 👋', lang: 'en'},
        {id: 'ts/1/1', group: 'ts/1', text: '再试一次', lang: 'zh-Hans'},
        {id: 'ts/1/3', group: 'ts/1', text: 'Bonjour', lang: 'fr'},
        {id: 'ts/2/4', group: 'ts/2', text: 'Good night.', lang: 'en'},
    ];
    const plain = neighbors(rows, false);
    assert.equal(plain.length, 1);
    const [row] = neighbors(rows, true);
    assert.deepEqual(row.expected, plain[0].expected);
    assert.deepEqual(row.input.hints, [{start: 9, end: 13}]);
    assert.equal(grade(row, {ranges: [[9, 13]], nn: 0}).correct, 1);
    assert.equal(grade(row, {ranges: [[0, 13]], nn: 0}).correct, 0);
});
