import assert from 'node:assert/strict';
import test from 'node:test';
import { contextual, entry } from './context.mjs';

const book = 'L. Brown, E. Davis. The People and Places of the North Coast. Marine Journal (2007), pp. 20–24.';
const lead = 'La première salle présente les enquêtes et les observations de plusieurs historiens de la ville.';
const near = 'Les archives de cette bibliothèque contiennent également plusieurs photographies de ces fouilles.';
const input = {text: book, to: 'fr', neighbors: [lead, near]};
const sent = {ranges: [[0, book.length]], nn: 1}, skipped = {ranges: [], nn: 1};
const french = Object.assign(() => 'fr', {supports: () => false});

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

test('专名列表需原文本身支持且两邻段一致，单向回退不能影响来源指定或局部区间', () => {
    const text = 'Frederick North, Walter Brand, Susan Davis, Peter Sims, Angus Smith, John Andrews and Sarah Bloom.';
    const raw = {...input, text}, full = {ranges: [[0, text.length]], nn: 0}, empty = {ranges: [], nn: 0};
    const yes = Object.assign(() => 'fr', {supports: () => true});
    const no = Object.assign(() => 'fr', {supports: () => false});
    const clash = Object.assign(s => s === lead ? 'fr' : 'en', {supports: () => true});
    assert.equal(contextual(raw, full, no, 'roster'), full);
    assert.equal(contextual(raw, full, clash, 'roster'), full);
    assert.equal(contextual({...raw, neighbors: [lead]}, full, yes, 'roster'), full);
    assert.deepEqual(contextual(raw, full, yes, 'roster'), empty);
    const different = {...raw, to: 'en', neighbors: [lead + ' La suite du catalogue.', near]};
    assert.deepEqual(contextual(different, empty, yes, 'index'), full);
    assert.equal(contextual({...different, sources: ['en']}, empty, yes, 'index'), empty);
    assert.equal(contextual({...different, slots: [{start: 0, end: text.length}]}, empty, yes, 'index'), empty);
});

test('单个正文和另一条书目不能覆盖具有独立短语的外文题名', () => {
    const text = 'Brown, A. Coastal Routes and Maritime Trade in the Northern Seas. River Press, 2008, pp. 24–38.';
    const second = 'Davis, L. An Atlas of Coastal Communities and Old Sea Routes. North Press, 2011, pp. 32–48.';
    const full = {ranges: [[0, text.length]], nn: 0};
    assert.equal(contextual({...input, text, neighbors: [lead, second]}, full, french, 'list'), full);
});

test('两段无法识别不等于一致，正文冲突时拒绝改变任一方向', () => {
    for (const mode of ['agree', 'pair', 'fallback', 'list']) {
        for (const raw of [skipped, sent]) {
            assert.equal(contextual(input, raw, () => undefined, mode), raw);
            assert.equal(contextual(input, raw, s => s === lead ? 'fr' : 'en', mode), raw);
            assert.equal(contextual(input, raw, s => s === near ? 'fr' : undefined, mode), raw);
        }
        assert.equal(contextual({...input, neighbors: [lead, 'short']}, sent, french, mode), sent);
    }
});

test('书目紧跟外语正文时保留完整句，不能让邻段覆盖独立语言证据', () => {
    const samples = [
        'This library contains several rare manuscript collections from the northern coast. Brown, A., Coastal Archives, 2004, pp. 20–30.',
        'La exposición reúne mapas antiguos conservados durante siglos por investigadores europeos. Santos, M., Atlas Marítimo, 2004, pp. 13–27.',
        'وُلد المؤرخ في مدينة ساحلية صغيرة، ودرس الوثائق القديمة سنوات طويلة، ثم نشر بحثاً مفصلاً عن طرق التجارة بين المدن. Martin, A., Archives du Port, 2004, pp. 18–31.',
        '本館長年保存北方沿海村落的航海紀錄，研究團隊整理手稿和歷史地圖，並向公眾開放原始資料，地方學者也持續參與相關研究與教育活動. Lin, M., Coastal Records, 2006, pp. 15–28.',
        'Independent researchers published a detailed report on the coast last year. Simon, M. Collections, 2005, pp. 12–16.',
    ];
    for (const text of samples) {
        const full = {ranges: [[0, text.length]], nn: 0};
        for (const mode of ['pair', 'list', 'agree', 'fallback', 'roster', 'index']) {
            assert.equal(contextual({...input, text}, full, french, mode), full);
        }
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
    assert.equal(contextual(input, sent, s => s === near ? 'es' : 'fr', 'list'), sent);
    const withBook = {...input, neighbors: [lead, book]};
    assert.equal(contextual(withBook, sent, s => s === lead ? 'fr' : 'en', 'list'), sent);
    const one = {...input, neighbors: [lead]};
    assert.equal(contextual(one, sent, french, 'fallback'), sent);
    assert.equal(contextual(one, skipped, () => undefined, 'pair'), skipped);
    assert.equal(contextual(one, skipped, () => undefined, 'fallback'), skipped);
    assert.deepEqual(contextual(one, skipped, () => 'other', 'fallback'), sent);
    assert.deepEqual(contextual({...input, to: 'en'}, skipped, french, 'agree'), sent);
});
