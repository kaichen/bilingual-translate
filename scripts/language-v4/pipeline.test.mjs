import assert from 'node:assert/strict';
import test from 'node:test';
import { attached, label, partition, typography, unquote } from './pipeline.mjs';
import { defaults } from '../language-v3/pipeline.mjs';

test('短句保留书名外证据，完整引文、对话和长段保持原样', () => {
    assert.equal(unquote('《お知らせ》是这篇文章中提到的书名。'), ' 是这篇文章中提到的书名。');
    for (const text of ['《お知らせ》', '« Comment vas-tu ? » – « Bien. »',
        '《この本の紹介がとても長い》介绍', 'Le nom «Settings» ' + 'reste en anglais. '.repeat(5)]) {
        assert.equal(unquote(text), text);
    }
});

test('单个词复核后几乎平局才保留初判，前向仍计费', () => {
    const model = partition({
        latin: () => new Float64Array([0, 1, -3, -4, -5, -6]),
        lookup: () => undefined,
        review: (word, _all, raw) => {
            const margin = word === 'strong' ? .5 : .1;
            return {...raw, margin, lang: 'en', scores: new Float64Array([margin, 0, -3, -4, -5, -6])};
        },
    }, {...defaults, bias: 0, route: 3.5, tie: 0, single: .25});
    assert.deepEqual(model.predict({text: 'close', to: 'fr'}), {ranges: [], nn: 1});
    for (const text of ['strong', 'two words']) {
        assert.deepEqual(model.predict({text, to: 'fr'}), {ranges: [[0, text.length]], nn: 1});
    }
    assert.deepEqual(model.predict({text: 'close', to: 'en'}), {ranges: [], nn: 1});
});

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

test('日期和完整句子不应用排版偏置，紧排标题与空格标题方向不同', () => {
    for (const text of ['2026年5月', '製品2号。', '正式公文和通用标题第2号']) assert.equal(typography(text), 0);
    assert.ok(typography('A版') < 0 && typography('A 版') > 0);
});

test('词级复核以槽为单位，快捷键不影响相邻的真实外语句，记录每次前向', () => {
    const model = partition({
        latin: () => new Float64Array([1, 0, -3, -4, -5, -6]),
        lookup: () => undefined,
        review: (_part, _models, r) => r,
    }, {...defaults, bias: 0, route: 3.5, tie: .75, acronym: true, titleTie: 1.25});
    const text = 'Brand Namehello', slots = [{start: 0, end: 10}, {start: 10, end: 15}];
    assert.deepEqual(model.predict({text, to: 'fr', slots}), {ranges: [[10, 15]], nn: 2});
    assert.deepEqual(model.predict({text, to: 'fr', slots, sources: ['en']}),
        {ranges: [[0, 10], [10, 15]], nn: 2});
});
