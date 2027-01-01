import test from 'node:test';
import assert from 'node:assert/strict';
import { recognize, sendParagraph } from './paragraph.mjs';
import { fit, languages, vocabulary, width } from './vocabulary.mjs';

const en = {lang: 'en', scores: [30, 12]};
const profile = () => ({words: .48, frequent: .28, grams: .76});

test('整词与三元组用相同的 Unicode 规范化和训练词序重放', () => {
    const rows = languages.flatMap(lang => Array.from({length: width}, (_, i) =>
        ({lang, text: 'Café ' + String.fromCodePoint(0x4e00 + i)})));
    const bytes = fit(rows);
    const score = vocabulary(bytes);
    assert.deepEqual(score('CAFE\u0301', 'fr'), {words: 1, frequent: 1, grams: 1});
    assert.equal(score('unseen example', 'en').frequent, 0);
    assert.throws(() => vocabulary(bytes.subarray(2)), /长度/);
});

test('拒判只撤销跳过目标语的授权，保留原文列表上的弱匹配', () => {
    const text = 'The expedition crossed the valley and the team returned to the village by night.';
    const known = recognize(text, en, profile);
    assert.equal(sendParagraph(known, {to:'en'}), false);
    const weak = recognize(text, en, () => ({words: .22, frequent: .06, grams: .63}));
    assert.deepEqual(weak, {possible:'en'});
    assert.equal(sendParagraph(weak, {to:'en'}), true);
    assert.equal(sendParagraph(weak, {to:'fr', sources:['en']}), true);
    assert.equal(sendParagraph(weak, {to:'fr', sources:['ja']}), false);
    const citation = 'River, A. (1998). The history of trade and the growth of cities across the valley.';
    assert.deepEqual(recognize(citation, en, profile), weak);
    assert.deepEqual(recognize(citation, en, profile, false), known);
});

test('未知文字和共用文字体系下高分但缺少词汇证据的片段均可回退', () => {
    const ru = {lang:'ru', scores:[40, 10]};
    const noMatch = () => ({words: .02, frequent: 0, grams: .2});
    for (const [text, guess] of [
        ['هذه فقرة عن المدينة وتاريخها', en],
        ['佢哋今日搭車去咗海邊，睇到好靚嘅日落。', en],
        ['КъыдэкIуэри щитащ, фи гъащIэр дыкъыдэлъхуар.', ru],
    ]) {
        const result = recognize(text, guess, noMatch);
        assert.deepEqual(result, {});
        assert.ok(sendParagraph(result, {to:guess.lang}));
        assert.ok(!sendParagraph(result, {to:'en', sources:['fr']}));
        assert.ok(sendParagraph(result, {to:'en', sources:['ar']}));
    }
    assert.deepEqual(recognize('無論這段文字的分類分數有多高，都應該先確認字系。', en, noMatch), {lang:'zh-Hans'});
});
