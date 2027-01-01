import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { baseline, evaluate, grade, production } from './evaluate.mjs';
import { example, regression } from './generator.mjs';

const mixed = example('case', 'mixed', [
    { text: '首页', lang: 'zh-Hans' }, { text: 'Retry now!', lang: 'en' }, { text: 'Non', lang: 'fr' },
], { to: 'zh-Hans', sources: ['en'], separator: '🚀' });

test('整段放行同时多送目标语和列表外原文，部分译文也计为漏译', () => {
    const run = ranges => grade(mixed, { ranges, nn: 0 });
    const all = run([[0, mixed.input.text.length]]);
    assert.equal(all.missed, 0);
    assert.equal(all.redundant, 1);
    assert.equal(all.outside, 1);
    assert.equal(run([[4, 9]]).missed, 1);
    assert.equal(run([[4, 9], [10, 13]]).correct, 1);
    for (const invalid of [[[3, 10]], [[0, 9], [8, 10]], [[0, 500]], [[0, 0]]]) {
        assert.throws(() => run(invalid), /无效送译区间/);
    }
});

test('同序比较区分修复和退化，候选无法从输入获取标签或更改偏好', () => {
    const same = example('same', 'mono', [{ text: 'Skip.', lang: 'en' }], { to: 'en' });
    const other = example('other', 'mono', [{ text: 'Skip.', lang: 'en' }], { to: 'fr' });
    const rows = [same, other];
    const { outcomes } = evaluate(rows, { predict: () => ({ ranges: [], nn: 0 }) });
    const { report: { total } } = evaluate(rows, { predict(input) {
        assert(!('expected' in input || 'id' in input || 'kind' in input));
        assert.throws(() => input.sources.push('fr'));
        return { ranges: [[0, input.text.length]], nn: 2 };
    } }, outcomes);
    assert.equal(total.fixed, 1);
    assert.equal(total.regressed, 1);
    assert.equal(total.routed, 2);
    assert.equal(total.nnCalls, 4);
});

test('用真实 DOM 抓取与语言判断重放 72 组行内和分段对照', async () => {
    const w = new Window({ url: 'https://example.org/languages' });
    for (const k of ['document', 'Node', 'NodeFilter', 'Text', 'Element', 'HTMLElement', 'HTMLAnchorElement', 'location', 'CSS']) {
        globalThis[k] = w[k];
    }
    globalThis.window = w;
    globalThis.getComputedStyle = w.getComputedStyle.bind(w);
    try {
        const { collectTranslationTargets } = await production('main/dom.ts');
        const { captureSegment } = await production('main/segments.ts');
        const api = await production('utils/common.ts');
        const model = baseline(api);
        let checked = 0;
        for (const row of regression()) {
            if (row.kind !== 'inline') continue;
            const { input } = row;
            const [hint] = input.hints;
            for (const tag of ['span', 'p']) {
                const article = document.createElement('article');
                const p = article.appendChild(document.createElement('p'));
                p.lang = 'zh';
                const prefix = p.textContent = input.text.slice(0, hint.start);
                const child = (tag === 'span' ? p : article).appendChild(document.createElement(tag));
                child.lang = hint.lang;
                const text = child.textContent = input.text.slice(hint.start);
                document.body.replaceChildren(article);
                const targets = collectTranslationTargets(article).map(t => captureSegment(t).source);
                assert.deepEqual(targets, tag === 'span' ? [input.text] : [prefix, text]);
                const actual = !api.shouldSkipTranslation(targets.at(-1), input.to, input.sources, () => input.page);
                assert.equal(model.predict({ ...input, text: targets.at(-1) }).ranges.length > 0, actual);
                checked++;
            }
        }
        assert.equal(checked, 144);
    } finally {
        await w.happyDOM.close();
    }
});
