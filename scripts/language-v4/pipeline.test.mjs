import assert from 'node:assert/strict';
import test from 'node:test';
import { attached, label } from './pipeline.mjs';

test('短标签可以用本地文字复核，已有语种证据不受影响', () => {
    const infer = text => !/[a-z]/iu.test(text) && /[标记]/u.test(text) ? {lang: 'zh-Hans'} : {};
    assert.equal(label('显示标记：Image Lab Extended', infer).lang, 'zh-Hans');
    assert.equal(label('X Y Z mark 标记 inside a coherent sentence', infer).lang, undefined);
    assert.equal(label('Player 1.0 标', infer).lang, undefined);
    assert.equal(label('显示标记：Image Lab Extended', () => ({lang: 'en'})).lang, 'en');
});

test('大写标识符、尾注与句尾运算式可随原文，两个句子仍需独立判断', () => {
    for (const text of ['ПРИМЕР.ARG.CNT', '関数を選びますか？( S)', '计算比值。R(x) = 1 / A(x)', '序号 i. ii. iii.']) {
        assert.ok(attached(text), text);
    }
    for (const text of ['Click here. この文を読みますか？(A)', '确定。Press enter.', '编辑器\nABC.X', 'One. Two.']) {
        assert.ok(!attached(text), text);
    }
});
