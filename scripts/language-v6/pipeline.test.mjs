import assert from 'node:assert/strict';
import test from 'node:test';
import { publication } from './pipeline.mjs';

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
