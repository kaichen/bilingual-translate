import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGS } from './search/code.mjs';
import { actionGap, combine, sentenceCuts, scriptLanguage } from './decision.mjs';

test('候选语言相近但动作相同时可跳过消歧，原文列表会改变决策', () => {
    const scores = LANGS.map(l => ({en: 5, fr: 4.8, ja: 2})[l] ?? 0);
    const en = { lang: 'en', scores, nn: 0 };
    const calls = [];
    const infer = combine(() => en, (...args) => {
        calls.push(args);
        return { lang: 'fr', nn: 1, scores: LANGS.map(l => l === 'fr' ? 5 : 0) };
    }, 1, 2);
    const auto = {to: 'ja', sources: []};
    assert.equal(actionGap(en, auto), 3);
    assert.equal(infer('texte', undefined, 'fr', auto).nn, 0);
    assert.deepEqual(infer('texte', undefined, 'fr', {to: 'ja', sources: ['fr']}), {lang: 'fr', nn: 1});
    assert.deepEqual(calls, [['texte', undefined, 'fr']]);
    assert.equal(infer('texte', undefined, 'fr', {to: 'en', sources: []}).nn, 1);
});

test('保留句首人名，优先遵守 DOM 标注，在句末引号处分开动作', () => {
    const text = 'Jules明天出发。';
    assert.deepEqual(sentenceCuts(text, []), [0, text.length]);
    assert.deepEqual(sentenceCuts(text, [{start: 0, end: 5, lang: 'fr'}]), [0, 5, text.length]);
    const quote = '“On y va.” Мне пора.';
    assert.ok(sentenceCuts(quote, []).includes(quote.indexOf('”')));
    assert.deepEqual(sentenceCuts('At 5 p.m.', []), [0, 9]);
    assert.deepEqual(sentenceCuts('Price 2.50', []), [0, 10]);
    assert.deepEqual(sentenceCuts('明天Привет', []), [0, 2, 8]);
});

test('仅在文字体系有区分度时走捷径，纯汉字及混排保留消歧机会', () => {
    assert.equal(scriptLanguage('お元気ですか？'), 'ja');
    assert.equal(scriptLanguage('안녕하세요'), 'ko');
    assert.equal(scriptLanguage('صباح الخير'), 'other');
    for (const text of ['東京大学', '언어と文字', '英語とEnglish', '明日とहिन्दी']) {
        assert.equal(scriptLanguage(text), undefined);
    }
});
