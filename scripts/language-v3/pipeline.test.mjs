import assert from 'node:assert/strict';
import test from 'node:test';
import { compose, defaults, send } from './pipeline.mjs';
import { body, classify } from './evidence.mjs';
import { supported } from './identifiers.mjs';
import { LANGS } from '../language/search/code.mjs';

const models = {
    latin() { return new Float64Array([10, 1, 1, 0, 0, 0]); },
    nonLatin() { return {lang: 'zh-Hans', margin: 6}; },
};

test('逐槽独立判定，保留相邻同语槽、非 BMP 字符和原文坐标', () => {
    const runner = compose(models, defaults);
    const text = '😀确认Go!Next';
    const slots = [{start: 0, end: 4}, {start: 4, end: 7}, {start: 7, end: text.length}];
    assert.deepEqual(runner.predict({text, slots, to: 'zh-Hans'}), {ranges: [[4, 7], [7, 11]], nn: 0});
    assert.deepEqual(runner.predict({text, slots, to: 'en'}).ranges, [[0, 4]]);
    assert.deepEqual(runner.predict({text, slots, to: 'fr'}).ranges, [[0, 4], [4, 7], [7, 11]]);
    assert.throws(() => runner.predict({text, slots: [{start: 0, end: 1}], to: 'en'}), RangeError);
});

test('未知证据、弱证据和明确语言在不同原文配置下独立决策', () => {
    const x = {length: 80, possible: 'fr'};
    assert.equal(send(x, {to: 'fr'}, defaults), true);
    assert.equal(send(x, {to: 'en', sources: ['fr']}, defaults), true);
    assert.equal(send(x, {to: 'en', sources: ['ru']}, defaults), false);
    assert.equal(send({length: 80}, {to: 'en', sources: ['nl']}, defaults), true);
    assert.equal(send({length: 80, lang: 'fr'}, {to: 'fr'}, defaults), false);
    assert.equal(send({length: 0}, {to: 'en'}, defaults), false);
});

test('只从有独立正文的推断输入剥离外文括注', () => {
    const text = '位于城市西侧的一座大型图书馆，设有开放阅览室并定期举办文学讲座。'.repeat(3);
    assert.equal(body(text + '（Public library）'), text + ' ');
    const quote = '简介（' + 'This paragraph supplies the full description. '.repeat(4) + '）';
    assert.equal(body(quote), quote);
});

test('短句近似平局时区分自动、明确指定和模型不支持的目标语', () => {
    const r = {length: 8, lang: 'fr', margin: .5, scores: [5, 5.5, 1, 0, -1, 2]};
    const policy = {...defaults, tie: .75, same: 1};
    assert.equal(send(r, {to: 'en'}, policy), false);
    assert.equal(send(r, {to: 'nl'}, policy), true);
    assert.equal(send(r, {to: 'en', sources: ['fr']}, policy), true);
    assert.equal(send(r, {to: 'fr', sources: ['ja', 'de']}, policy), false);
});

test('西里尔长段有字形相似性时用词覆盖约束原文列表，自动模式仍放行', () => {
    const text = 'Проверка соответствия длинного фрагмента текста выбранному языку перевода.';
    const runner = words => compose({
        nonLatin: () => ({lang: 'ru', margin: 7}),
        profile: () => ({words, grams: .47, frequent: 0}),
    }, defaults);
    const input = {text, to: 'en', sources: ['ru']};
    assert.deepEqual(runner(.08).predict(input).ranges, []);
    assert.deepEqual(runner(.08).predict({...input, sources: []}).ranges, [[0, text.length]]);
    assert.deepEqual(runner(.2).predict(input).ranges, [[0, text.length]]);
});

test('标识符候选只依赖训练分布，普通单词仍走原模型', () => {
    const data = new Uint8Array(LANGS.length * 2);
    data[LANGS.indexOf('de') * 2] = 10;
    data[LANGS.indexOf('fr') * 2] = 5;
    const model = compose({...models, codes: supported(data)}, defaults);
    const predict = (to, sources, text = 'H.264') => model.predict({text, to, sources});
    assert.deepEqual(predict('fr'), {ranges: [], nn: 0});
    assert.deepEqual(predict('en', ['de']).ranges, [[0, 5]]);
    assert.deepEqual(predict('en', ['ru']).ranges, []);
    assert.deepEqual(predict('fr', [], 'Chapter 4').ranges, [[0, 9]]);
    const words = compose({...models, codes: supported(data), lookup: () => new Uint8Array(6)},
        {...defaults, wordMargin: 8});
    assert.deepEqual(words.predict({text: 'CHAPTER 4', to: 'fr'}).ranges, [[0, 9]]);
});

test('短标题有一个外文品牌时，保留本地文字的语种证据和完整区间', () => {
    const runner = compose({...models, nonLatin: value => /[a-z]/i.test(value) ? {} : {lang: 'ja', margin: 6}},
        {...defaults, names: true});
    const text = 'StreamPlayer 操作';
    assert.deepEqual(runner.predict({text, to: 'ja'}).ranges, []);
    assert.deepEqual(runner.predict({text, to: 'en'}).ranges, [[0, text.length]]);
});

test('有年份的书目允许本地标题提供证据，连续外语正文仍按自身语言判断', () => {
    const detector = {...models, nonLatin: () => ({}), lookup: () => new Uint8Array(6),
        profile: () => ({words: .7, frequent: .5, grams: .8})};
    const config = {...defaults, context: true, references: true};
    const title = '年度书目：History of Northern Europe, Selected Translations and Reference Material, 2019';
    const text = '引文：In 2019 the committee asked the staff to prepare a new guide for students.';
    assert.equal(classify(title, detector, config).lang, 'zh-Hans');
    assert.equal(classify(text, detector, config).lang, 'en');
    assert.equal(classify(text + ' The first edition was published in May.', detector, config).lang, 'en');
});

test('文言特征集中的长段保留中文弱匹配，现代叙述中的少量引文不降级', () => {
    const text = '昔有行者，问津于野。其人曰，江之北有舟，而岸之南多石，宜慎之也。'.repeat(4);
    const model = compose(models, {...defaults, classical: true});
    assert.deepEqual(model.predict({text, to: 'zh-Hans'}).ranges, [[0, text.length]]);
    assert.deepEqual(model.predict({text, to: 'en', sources: ['zh-Hans']}).ranges, [[0, text.length]]);
    const modern = '我们在这本书的最后一页看到了一段古代的引文。'.repeat(4) + '其人曰，江之北有舟。';
    assert.deepEqual(model.predict({text: modern, to: 'zh-Hans'}).ranges, []);
});

test('长引文的本地数字不构成英语匹配，全角数字及已支持的引文前缀除外', () => {
    const detector = {...models, lookup: () => new Uint8Array(6),
        profile: () => ({words: .7, frequent: .5, grams: .8})};
    const model = compose(detector, {...defaults, regional: true});
    const text = 'The new catalogue provides a complete list of publications for the year ';
    const article = text + '২০২০।';
    assert.deepEqual(model.predict({text: article, to: 'en'}).ranges, [[0, article.length]]);
    assert.deepEqual(model.predict({text: article, to: 'ja', sources: ['en']}).ranges, []);
    assert.deepEqual(model.predict({text: '引文：' + text + '２０２０.', to: 'en'}).ranges, []);
});
