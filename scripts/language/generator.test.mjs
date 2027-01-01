import { test } from 'node:test';
import assert from 'node:assert/strict';
import { example, generate, regression } from './generator.mjs';

const originals = [
    { id: '1', text: '再试一次。', lang: 'zh-Hans', group: 'a' },
    { id: '2', text: 'Try again.', lang: 'en', group: 'a' },
    { id: '3', text: '更新が完了しました。', lang: 'ja', group: 'b' },
    { id: '4', text: 'Bonjour !', lang: 'fr', group: 'c' },
];

test('同种子重放，替换种子改变样本，混排不拼接同组译文', () => {
    const run = seed => Array.from(generate(originals, 'mixed', 100, seed));
    const rows = run(100);
    assert.deepEqual(rows, run(100));
    assert.notDeepEqual(rows, run(101));
    for (const { origins, input, expected } of rows) {
        const [a, b] = origins.map(id => originals.find(x => x.id === id));
        assert.notEqual(a.group, b.group);
        for (const [i, span] of expected.entries()) {
            assert.equal(input.text.slice(span.start, span.end), [a, b][i].text);
        }
        assert(!input.sources.includes(input.to));
    }
    assert.throws(() => Array.from(generate(originals.slice(0, 2), 'mixed')), /独立/);
});

test('混排按 UTF-16 区间分别标注目标语言、允许和排除，错误 lang 不覆盖真值', () => {
    const { input, expected } = example('test', 'mixed', [
        { ...originals[0], text: '✅ 🚀 完成。' }, { ...originals[1], hint: 'fr' }, originals[2],
    ], { to: 'zh-Hans', sources: ['en'], separator: '\n' });
    assert.deepEqual(expected.map(s => s.action), ['target', 'translate', 'excluded']);
    const [hint] = input.hints;
    assert.equal(input.text.slice(hint.start, hint.end), 'Try again.');
    assert.equal(hint.lang, 'fr');
});

test('重建 52 组句号和 72 组 DOM 对照，保持外语内容与期望不变', () => {
    const rows = [...regression()];
    assert.equal(new Set(rows.map(x => x.id)).size, 52 * 2 + 72 * 3);
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const r of rows) {
        if (r.id.endsWith('-59')) {
            const after = byId.get(r.id.slice(0, -2) + '60');
            assert.equal(r.input.text + '.', after.input.text);
            assert.equal(r.expected[0].action, after.expected[0].action);
        } else if (r.kind === 'inline') {
            const prefix = byId.get(r.id.replace('inline', 'prefix'));
            const foreign = byId.get(r.id.replace('inline', 'foreign'));
            assert.equal(r.input.text, prefix.input.text + foreign.input.text);
            assert.deepEqual(r.expected.map(x => x.action), ['target', 'translate']);
        }
    }
});
