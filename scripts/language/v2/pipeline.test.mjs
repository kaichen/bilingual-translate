import assert from 'node:assert/strict';
import test from 'node:test';
import { compose, boundaries } from './pipeline.mjs';
import { elementTarget, withDom } from './dom-fixture.mjs';
import { replay } from './dom.mjs';
import { makeModel } from './search/model.mjs';
import { LANGS } from '../search/code.mjs';

function infer(text) {
    const lang = /\p{Script=Han}/u.test(text) ? 'zh-Hans' : 'en';
    return {lang, scores: LANGS.map(k => lang === k ? 9 : 0), nn: 0};
}

test('连续同语缩写保留为整段，单次独立字系切换可以拆分', () => {
    const article = 'The museum is near St. James Park. It opens six days a week and has a new gallery.';
    assert.deepEqual(boundaries({text: article}, infer), [0, article.length]);
    const note = '请阅读第二节的说明。';
    assert.deepEqual(boundaries({text: note + article}, infer), [0, note.length, note.length + article.length]);
    const branded = 'The guide lists 中文 titles for every book in the school library and the reading room.';
    assert.deepEqual(boundaries({text: branded}, infer), [0, branded.length]);
});

test('在真实抓取与回填链路分别判断两个边界，保留短标题和链接', () => withDom(async api => {
    document.body.innerHTML = '<p><bdi>这段保留</bdi> <bdi>🧭 Read <a>the guide</a></bdi></p>';
    const host = document.querySelector('p'), link = host.querySelector('a');
    const before = host.innerHTML;
    const model = compose(makeModel(infer), infer);
    const sent = [];
    const undo = await replay(api, elementTarget(host), model, {to: 'zh-Hans'}, async text => {
        sent.push(text);
        return text.replace('Read', '阅读').replace('the guide', '指南');
    });
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0], /这段保留/);
    assert.equal(host.textContent, '这段保留 🧭 阅读 指南');
    assert.equal(host.querySelector('a'), link);
    undo();
    assert.equal(host.innerHTML, before);
}));

test('未知段落默认送译，限定原文后仍保留匹配的短句并累计实际前向数', () => {
    const text = 'ڕۆژی نوێ لە شارەکەدا دەست پێ دەکات '.repeat(3);
    const model = compose({predict: ({text}) => ({ranges:[[0,text.length]], nn:1})}, infer);
    const full = {text: text + 'read', to:'en',
        slots:[{start:0, end:text.length}, {start:text.length, end:text.length + 4}]};
    assert.deepEqual(model.predict(full), {ranges:[[0,text.length],[text.length,text.length+4]], nn:1});
    assert.deepEqual(model.predict({...full, sources:['fr']}), {ranges:[[text.length,text.length+4]], nn:1});
});
