import assert from 'node:assert/strict';
import test from 'node:test';
import { projection, replay } from './dom.mjs';
import { elementTarget, withDom } from './dom-fixture.mjs';
import { mixedDom } from './banks.mjs';

test('同一对混排仅改变可观察边界，保留输入与相反动作，不向预测器泄漏语言', () => withDom(api => {
    const rows = [
        {id: 'a', group: 'one', text: '读一下这份说明', lang: 'zh-Hans'},
        {id: 'b', group: 'two', text: 'Review this note 🧭', lang: 'en'},
        {id: 'c', group: 'three', text: 'Dai un’occhiata', lang: 'it'},
    ];
    const {dom, flat} = mixedDom(api, {example: rows}, 11, 20);
    for (const [i, row] of dom.entries()) {
        const {slots, ...rest} = row.input;
        assert.deepEqual(rest, flat[i].input);
        assert.deepEqual(row.expected, flat[i].expected);
        assert.deepEqual(row.expected.map(p => p.action).sort(), ['target', 'translate']);
        assert.equal(slots.length, 2);
        assert.ok(Object.isFrozen(slots) && slots.every(slot => !slot.lang && Object.isFrozen(slot)));
        assert.doesNotMatch(rest.text, /protected/);
    }
    assert.throws(() => mixedDom(api, {one: rows.slice(0, 1)}, 11, 1), /另一语种/);
}));

test('从抓取到还原保留同语、受保护节点、事件和 UTF-16 区间', () => withDom(async api => {
    document.body.innerHTML = '<article><p lang="zh-CN">  保留这段。<br><span lang="en-US">🧭 Read ' +
        '<a href="/private"><strong>the guide</strong></a> today.</span>' +
        '<code>SECRET</code><i hidden>SECRET</i><button>SECRET</button>  </p></article>';
    const [target] = api.collectTranslationTargets(document.querySelector('article'));
    const host = target.host, before = host.innerHTML, link = host.querySelector('a');
    let clicks = 0;
    link.addEventListener('click', e => { e.preventDefault(); clicks++; });
    const model = {predict(input) {
        assert.equal(input.text, '保留这段。🧭 Read the guide today.');
        assert.equal(input.local, 'zh-Hans');
        assert.deepEqual(input.slots.map(x => [input.text.slice(x.start, x.end), x.lang]),
            [['保留这段。', undefined], ['🧭 Read the guide today.', 'en']]);
        return {ranges: [[input.slots[1].start, input.slots[1].end]]};
    }};
    let calls = 0;
    const undo = await replay(api, target, model, {}, value => {
        calls++;
        assert.doesNotMatch(value, /保留|SECRET|private/);
        return value.replace('Read', '阅读').replace('the guide', '指南').replace('today.', '。');
    });
    assert.equal(calls, 1);
    assert.equal(host.querySelector('a'), link);
    assert.equal(link.textContent, '指南');
    assert.equal(host.firstChild.data, '  保留这段。');
    link.click();
    assert.equal(clicks, 1);
    undo();
    assert.equal(host.innerHTML, before);
    assert.equal(host.querySelector('a'), link);
}));

test('样式与链接不分句，空白、节点组和代理对投影到原编号串', () => withDom(async api => {
    document.body.innerHTML = '<p>  开始<i>🧭</i><a>Re</a>ad it now. <b>尾部</b></p>';
    const host = document.querySelector('p');
    const target = {kind: 'node-group', host, nodes: Array.from(host.childNodes).slice(0, -1)};
    const view = projection(api.captureSegment(target));
    assert.deepEqual(view.input.slots, []);
    assert.equal(view.input.text, '开始🧭Read it now.');
    assert.throws(() => view.requests([[2, 3]]), /区间无效/);
    assert.throws(() => view.requests([[0, 4], [2, 7]]), /区间无效/);
    const undo = await replay(api, target, {predict: () => ({ranges: [[4, view.input.text.length]]})}, {}, text => {
        assert.equal(text.replace(/⟦\/?\d+⟧/g, ''), 'Read it now.');
        return text.toUpperCase();
    });
    assert.equal(host.textContent, '  开始🧭READ IT NOW. 尾部');
    undo();
    assert.equal(host.textContent, '  开始🧭Read it now. 尾部');
}));

test('拒绝失去占位符、节点换代和语言声明改变后的迟到结果', () => withDom(async api => {
    for (const change of ['bad', 'lang', 'node', 'spaces']) {
        document.body.innerHTML = '<p>Read <em lang="en">this note</em> now.</p>';
        const target = elementTarget(document.querySelector('p'));
        const result = await replay(api, target, {predict: ({text}) => ({ranges: [[0, text.length]]})}, {}, text => {
            if (change === 'lang') document.querySelector('em').lang = 'fr';
            if (change === 'node') target.host.innerHTML = target.host.innerHTML;
            if (change === 'spaces') target.host.firstChild.data = '  Read ';
            return change === 'bad' ? '丢号' : text.toUpperCase();
        });
        assert.equal(result, null);
        assert.equal(target.host.textContent, change === 'spaces' ? '  Read this note now.' : 'Read this note now.');
    }
}));
