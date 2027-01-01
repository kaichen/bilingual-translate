import assert from 'node:assert/strict';
import test from 'node:test';
import { review, russian, sentence, unsupported } from './pipeline.mjs';

const a = '🧭 An illustrated introduction to the history of the old canals in the city.';
const b = 'A short book on transport policy and urban development in modern Europe.';
const text = a + '\n' + b;
const slots = [{start: 0, end: a.length}, {start: a.length + 1, end: text.length}];

test('长段复核只变更完整语义区间，保留坐标、顺序和原实际调用次数', () => {
    const input = {text, to: 'en', slots};
    const decision = {ranges: [[0, a.length]], nn: 1};
    const check = review(input, decision, (_, to, sent) => to === 'en' && !sent);
    assert.deepEqual(check, {ranges: [[a.length + 1, text.length]], nn: 1});
    assert.deepEqual(decision.ranges, [[0, a.length]]);
    assert.deepEqual(review(input, check, () => true).ranges, [[0, a.length], [a.length + 1, text.length]]);
});

test('保留底层推断的局部边界、显式来源和有提示的语义区间', () => {
    const decision = {ranges: [[0, a.length]], nn: 0};
    const never = () => assert.fail('不应复核');
    for (const extra of [{}, {slots, sources: ['fr']}, {slots, hints: [slots[1]]}]) {
        assert.equal(review({text, ...extra}, decision, never), decision);
    }
});

test('专名之间需有能独立识别的英语正文，书目、异文和本地数字保留原判', () => {
    const phrase = 'The museums in Berlin and Paris were designed by architects from Rome.';
    const score = t => {
        assert.equal(t, 'museums in and were designed by architects from');
        return {lang: 'en', coverage: .75, margin: 12};
    };
    assert.ok(sentence(phrase, score));
    assert.equal(sentence(phrase, () => ({lang: 'en', coverage: .55, margin: 12})), false);
    for (const detail of [' 1991–2011', ' ISBN 0123456', ' ١٩٩٢', ' 说明']) {
        assert.equal(sentence(phrase + detail, score), false);
    }
});

test('法语专名之间需有不同的普通词，重复地名中的冠词不够', () => {
    const strong = () => ({lang: 'fr', coverage: .8, margin: 16});
    assert.equal(sentence('Les quartiers de Paris sont des lieux pour les artistes de Lyon et Marseille.', strong, 'fr'), true);
    assert.equal(sentence('Paris et les Alpes, Nantes et les Vosges, Toulouse et les Pyrénées.', strong, 'fr'), false);
});

test('西里尔字母的长专名仍需字符证据，乌克兰字符和证据稀疏的页码引用可回退', () => {
    const article = 'Крупные сибирские города и старинные торговые пути восточной части страны.';
    const script = () => ({signed: 18});
    const profile = () => ({grams: .42});
    assert.equal(russian(article, true, script, profile), false);
    assert.equal(russian(article, true, () => ({signed: -1}), profile), true);
    assert.equal(russian(article + ' Історія', true, script, profile), true);
    const book = 'Журнал европейских авторов, материалы конференции по проблемам экологии, 2002. С. 20.';
    assert.equal(russian(book, false, script, profile), true);
    assert.equal(russian(book, false, script, () => ({grams: .8})), false);
});

test('词表覆盖不足时复核普通词，不用另一个语种的低覆盖推翻已有的英语判断', () => {
    const low = lang => () => ({lang, coverage: .25});
    assert.equal(unsupported(a, 'en', low('en')), true);
    assert.equal(unsupported(a, 'en', low('es')), false);
    const note = 'La fête du village et les anciens habitants du quartier.';
    assert.equal(unsupported(note, 'fr', low('fr'), () => ({grams: .8})), false);
    assert.equal(unsupported(note, 'fr', low('fr'), () => ({grams: .6})), true);
});
