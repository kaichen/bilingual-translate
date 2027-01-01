import assert from 'node:assert/strict';
import test from 'node:test';
import { elementTarget, withDom } from '../language/v2/dom-fixture.mjs';
import { collect, replayArticle } from './article-dom.mjs';

const first = 'The first floor was originally used for meetings and is now part of the regional museum.';
const second = 'The district retained two public parks and built a third playground for residents.';
const current = 'A. Example, The Natural History of a Coastal City, University Press, 2018, pp. 50–60.';
const unrelated = 'An unrelated passage from an entirely separate chapter must not become evidence.';

test('同篇文章首段和距离最近的段落不包括隐藏、受保护、嵌套文章和引文', () => withDom(api => {
    document.body.innerHTML = '<article><p>' + unrelated + '</p></article><article>' +
        '<p hidden>' + unrelated + '</p><nav><p>' + unrelated + '</p></nav>' +
        '<p><code>secret</code><a>' + first + '</a><i style="display:none">hidden</i></p>' +
        '<p>' + second + '</p><article><p>' + unrelated + '</p></article>' +
        '<p>' + first.toUpperCase() + '</p><p id="read">' + current + '</p>' +
        '<blockquote><p>' + unrelated + '</p></blockquote></article>';
    const target = elementTarget(document.querySelector('#read'));
    assert.deepEqual(collect(api, target).map(x => x.text), [first, second]);
    assert.deepEqual(collect(api, {...target, kind: 'node-group'}), []);
    document.body.append(target.host);
    assert.deepEqual(collect(api, target), []);
}));

test('继承页面语言或指定原文时，直接使用原有决策，不附带邻段', () => withDom(async api => {
    document.body.innerHTML = '<article><p>' + first + '</p><p id="read">' + current + '</p><p>' + second + '</p></article>';
    const target = elementTarget(document.querySelector('#read'));
    let calls = 0;
    const model = {predict(input) {
        calls++;
        assert.equal(input.neighbors, undefined);
        if (!input.sources) assert.equal(input.local, 'fr');
        return {ranges: []};
    }};
    document.documentElement.lang = 'fr';
    await replayArticle(api, target, model, {}, () => assert.fail());
    document.documentElement.removeAttribute('lang');
    await replayArticle(api, target, model, {sources: ['en']}, () => assert.fail());
    assert.equal(calls, 2);
}));

test('排除独立的侧栏、图注和导航，首段与近段均来自主文章', () => withDom(api => {
    document.body.innerHTML = '<article><div role="complementary"><p>' + unrelated + '</p></div>' +
        '<p>' + first + '</p><p>' + second + '</p><figure><p>' + unrelated + '</p></figure>' +
        '<div role="navigation"><p>' + unrelated + '</p></div><p id="read">' + current + '</p></article>';
    const target = elementTarget(document.querySelector('#read'));
    assert.deepEqual(collect(api, target).map(x => x.text), [first, second]);
}));

test('距离相同优先上文，按码点截取，只有本段进入请求并能完整撤销', () => withDom(async api => {
    const lead = '山'.repeat(223) + '🧭' + first;
    document.body.innerHTML = '<article><p>' + lead + '</p><p>' + second + '</p><p id="read">' + current +
        '</p><p>' + unrelated + '</p></article>';
    const target = elementTarget(document.querySelector('#read')), before = document.body.innerHTML;
    const model = {predict({text, neighbors}) {
        assert.equal(text, current);
        assert.deepEqual(neighbors, ['山'.repeat(223) + '🧭', second]);
        return {ranges: [[0, text.length]]};
    }};
    const undo = await replayArticle(api, target, model, {}, text => {
        assert.equal(text, current);
        return '译文';
    });
    assert.equal(target.host.textContent, '译文');
    undo();
    assert.equal(document.body.innerHTML, before);
}));

test('请求飞行期间邻段换节点、换位置、换字或变为隐藏时不回填', () => withDom(async api => {
    for (const mutate of [p => p.replaceWith(p.cloneNode(true)), p => p.parentElement.append(p),
        p => { p.textContent = unrelated; }, p => { p.hidden = true; }]) {
        document.body.innerHTML = '<article><p>' + first + '</p><p>' + second + '</p><p id="read">' +
            current + '</p></article>';
        const target = elementTarget(document.querySelector('#read'));
        const model = {predict: ({text}) => ({ranges: [[0, text.length]]})};
        const result = await replayArticle(api, target, model, {}, () => {
            mutate(document.querySelector('p'));
            return '过期';
        });
        assert.equal(result, null);
        assert.equal(target.host.textContent, current);
    }
}));
