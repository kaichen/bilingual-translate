import assert from 'node:assert/strict';
import test from 'node:test';
import { contextual, entry } from './context.mjs';

const book = 'L. Brown, E. Davis. The People and Places of the North Coast. Marine Journal (2007), pp. 20–24.';
const lead = 'La première salle présente les enquêtes et les observations de plusieurs historiens de la ville.';
const near = 'Les archives de cette bibliothèque contiennent également plusieurs photographies de ces fouilles.';
const input = {text: book, to: 'fr', neighbors: [lead, near]};
const sent = {ranges: [[0, book.length]], nn: 1}, skipped = {ranges: [], nn: 1};
const french = () => 'fr';

test('完整外语正文不被同页主语种覆盖，正文引用书目时也保留送译', () => {
    for (const text of ['The library was founded in 1908 and its first director published five books.',
        'In 2007 they opened a public reading room in the main hall. See Brown, A. pp. 20–24.',
        'The author explained that these books inspired him. Smith, P., History, 2001.',
        'B. Smith. This photo is different from the one on the front page. ISBN 1234567.']) {
        assert.equal(entry(text), false);
        const full = {ranges: [[0, text.length]], nn: 0};
        assert.equal(contextual({...input, text}, full, french, 'pair'), full);
    }
});

test('只调整完整书目。原有边界、原文列表和层级语言优先', () => {
    assert.equal(entry(book), true);
    assert.deepEqual(contextual(input, sent, french, 'agree'), skipped);
    const never = () => assert.fail('不可读取邻段');
    for (const patch of [{page: 'en'}, {local: 'ko'}, {hints: [{}]}, {sources: ['en']},
        {slots: [{}]}, {neighbors: []}, {neighbors: ['brief', 'short']}]) {
        assert.equal(contextual({...input, ...patch}, sent, never, 'pair'), sent);
    }
    const mixed = {ranges: [[1, 10]], nn: 0};
    assert.equal(contextual(input, mixed, never, 'fallback'), mixed);
});

test('上下文冲突、无上下文和单邻段不可直接触发同语跳过', () => {
    assert.equal(contextual(input, sent, s => s === near ? 'es' : 'fr', 'agree'), sent);
    assert.equal(contextual(input, sent, s => s === near ? 'es' : 'fr', 'lead'), sent);
    const withBook = {...input, neighbors: [lead, book]};
    assert.deepEqual(contextual(withBook, sent, s => s === lead ? 'fr' : 'en', 'lead'), skipped);
    const one = {...input, neighbors: [lead]};
    assert.equal(contextual(one, sent, french, 'fallback'), sent);
    assert.equal(contextual(one, skipped, () => undefined, 'pair'), skipped);
    assert.deepEqual(contextual(one, skipped, () => undefined, 'fallback'), sent);
    assert.deepEqual(contextual({...input, to: 'en'}, skipped, french, 'agree'), sent);
});
