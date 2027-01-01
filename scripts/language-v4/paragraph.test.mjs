import assert from 'node:assert/strict';
import test from 'node:test';
import { letters } from '../language-v3/evidence.mjs';
import { refine } from './paragraph.mjs';

test('中文段落保留书名中的假名，书名外有假名时不改判', () => {
    const check = text => refine(text, {lang: 'ja', length: letters(text)}, {}, {}).lang;
    const prose = '这篇文章讲述了作者第一次访问东京时的经历。'.repeat(4);
    assert.equal(check(prose + '书名为《さくらの季節》。'), 'zh-Hans');
    assert.equal(check(prose + '《さくらの季節》を読む。'), 'ja');
});

test('外语标题需有独立注记，孤立罗马数字与乌克兰词中字母分开处理', () => {
    const options = {annotations: true, extraContext: true};
    const models = {profile: () => ({words: .5, grams: .75, frequent: .25}), nonLatin: () => ({signed: 50})};
    const prefix = '这是标题：';
    const foreign = 'An illustrated history of physical geography and exploration in the nineteenth century.';
    const paragraph = (t, lang) => refine(t, {length: letters(t), lang}, models, options).lang;
    assert.equal(paragraph(prefix + foreign, 'en'), 'zh-Hans');
    assert.equal(paragraph(foreign + ' русский текст', 'en'), 'en');
    const text = 'Новые экскурсии по музею будут проводиться по выходным дням и в праздники. ';
    assert.equal(paragraph(text + 'Николай І', 'uk'), 'ru');
    assert.equal(paragraph(text + 'Історія', 'uk'), 'uk');
});

test('西里尔文字需有词或密集字组支持，异文字符、书目和低分保留拒判', () => {
    const models = {
        profile: () => ({grams: .46, words: .12}),
        nonLatin: () => ({signed: 6}),
    };
    const text = 'Уже скоро начнутся длинные зимние вечера и в саду зажгутся цветные огни.'.repeat(2);
    const check = (suffix, override) => refine(text + suffix, {length: letters(text + suffix)},
        {...models, ...override}, {});
    assert.equal(check('').lang, 'ru');
    assert.equal(check(' ө').lang, undefined);
    assert.equal(check(' С. 15').lang, undefined);
    assert.equal(check('', {nonLatin: () => ({signed: -.2})}).lang, undefined);
    assert.equal(check('', {profile: () => ({grams: .46, words: 0})}).lang, undefined);
});

test('仅有页码、年份或排版不足以决定引用语言', () => {
    const options = {annotations: true, imprints: true};
    const check = (text, score = 30) => refine(text, {length: letters(text)}, {
        profile: () => ({grams: .45, words: .12}),
        nonLatin: () => ({signed: score}),
        latin: () => { throw new Error('无弱候选时无需复核拉丁语系'); },
    }, options).lang;
    const book = 'Alice et Dan (1997). An illustrated introduction to the history of the city and its canals : 89–102.';
    assert.equal(check(book), 'fr');
    assert.equal(check(book.replace(' et ', ' and ')), undefined);
    assert.equal(check(book.replace('1997', '')), undefined);
    const paper = 'Петров\u00a0К.\u00a0В. История городских железных дорог // Наука и транспорт. 2010. С. 15–22.';
    assert.equal(check(paper), 'ru');
    assert.equal(check(paper, 3), undefined);
    assert.equal(check(paper.replaceAll('\u00a0', ' ')), undefined);
    assert.equal(check(paper.replace('транспорт', 'транспорті')), undefined);
});
