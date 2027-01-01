import assert from 'node:assert/strict';
import test from 'node:test';
import { authorList, edition, formatting, publication } from './pipeline.mjs';

test('纯专名和作者缩写不构成普通正文，少量关键语法词可保留原判', () => {
    const names = 'Abbott, A. Burke, B. Grant, G. The Northern Waterways. London.';
    assert.equal(authorList(names, 'en'), true);
    assert.equal(authorList(names + ' during winter', 'en'), false);
    assert.equal(authorList(names + ' dans Paris', 'fr'), false);
    assert.equal(authorList('Oxford University Press, New York, London, Edinburgh', 'en'), false);
    assert.equal(authorList('Abbott, A. wrote about rivers and mountains.', 'en'), false);
});

test('表格的英语格式属性只有在重复且占主导时才触发复核', () => {
    const field = '| text-align="right" | 15 || width=wide |';
    assert.equal(formatting(field + ' Juli'), true);
    assert.equal(formatting('| width=wide | Juli'), false);
    assert.equal(formatting(field + ' The leaves begin to turn red and yellow at the end of every summer.'), false);
    assert.equal(formatting('A | B | C | D = E'), false);
});

test('引用的语言需要年份和编者证据，或可辨认的东亚题名标记', () => {
    const title = 'Catalogue of Old Bridges and Stone Buildings in the Northern Coastal Region';
    assert.equal(edition(title + ', éd. par Pierre et Marie, 2004.'), 'fr');
    assert.equal(edition(title + ', éd. par Pierre et Marie.'), undefined);
    assert.equal(edition(title + ', éd. Robert, 2004.'), undefined);
    assert.equal(edition('Wilson、Smith『' + title + '』'), 'ja');
    assert.equal(edition('目录：“' + title + '”'), 'zh-Hans');
    assert.equal(edition('This volume was edited by Wilson、Smith『' + title + '』'), undefined);
    assert.equal(edition('The catalogue of old books: 『' + title + '』'), undefined);
});

const monograph = 'История железных дорог и развитие промышленности на севере России';
const citation = monograph + ' // Сборник научных статей. 2002. - С. 7–25.';

test('自动来源的书目拒判需要多个出版标记，不因年份、网址或夹在正文中的页码回退', () => {
    assert.equal(publication(citation, false), true);
    assert.equal(publication(monograph + ' // Сборник. ISBN 123. 2011.', false), true);
    for (const line of [monograph + ' 2012.', monograph + ' https://example.com/2000 ISBN 123.',
        citation.replace('2002', ''), citation.replace(' - ', ' — '), 'Она пишет, что ' + citation]) {
        assert.equal(publication(line, false), false);
    }
});

test('不换行空格需俄语字符分差支持，保留其他语种和书目编号的拒判', () => {
    const note = monograph + ' в 2003\u00a0году.';
    const strong = () => ({signed: 18});
    assert.equal(publication(note, true, strong, true), false);
    assert.equal(publication(note, true, () => ({signed: .5}), true), true);
    for (const line of [note + ' Історія', note + ' ISBN 123', note + ' London', note.replace('\u00a0', ' ')]) {
        assert.equal(publication(line, true, strong, true), true);
    }
});
