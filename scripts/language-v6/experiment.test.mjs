import assert from 'node:assert/strict';
import test from 'node:test';
import { aligned } from './banks.mjs';
import { confirm, verdict } from './experiment.mjs';

test('判读只能换标签，不能调换样本、替换正文或删除分歧', () => {
    const a = {text: 'Alpha', id: 'a', lang: 'en', group: '1'};
    const b = {text: 'Bravo', id: 'b', lang: 'fr', group: '2'};
    aligned([a, b], [{...a, lang: 'und'}, b]);
    for (const wrong of [[a], [b, a], [a, {...b, text: 'Delta'}], [a, {...b, group: '1'}]]) {
        assert.throws(() => aligned([a, b], wrong));
    }
});

test('判读与项目必须同时通过，共享组失败影响两侧，flat 不参与放行', () => {
    const yes = {release: true}, no = {release: false};
    const common = {ui: yes, prose: yes};
    const articles = {wiki: yes, unknown: yes, dom: yes, flat: no};
    const primary = {...common, ...articles};
    assert.equal(verdict(primary, articles).release, true);
    assert.deepEqual(verdict({...primary, unknown: no}, articles),
        {projectPass: false, passagePass: true, release: false});
    assert.deepEqual(verdict(primary, {...articles, wiki: no}),
        {projectPass: true, passagePass: false, release: false});
    assert.deepEqual(verdict({...primary, ui: no}, articles),
        {projectPass: false, passagePass: false, release: false});
});

test('失败后改名不能重试，达标后确认同一代码与权重', () => {
    const slot = {options: {cutoff: 1}, keys: ['a'], bytes: 10};
    const frozen = {wave: 'h', winner: 'old', registry: {old: slot}, weights: {a: 'same'}};
    const next = {...frozen, wave: 'i'};
    assert.throws(() => confirm({release: false, frozen}, {...next, winner: 'new', registry: {new: slot}}));
    confirm({release: true, frozen}, next);
    for (const patch of [{weights: {a: 'different'}}, {sources: 'new'}, {regression: 0}]) {
        assert.throws(() => confirm({release: true, frozen}, {...next, ...patch}));
    }
});
