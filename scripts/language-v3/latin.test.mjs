import assert from 'node:assert/strict';
import test from 'node:test';
import { classes, classifier, encode, features, forward, width, words } from './latin.mjs';

test('正负对比与公用偏移编解码后，六路相对分差不变', () => {
    const table = new Float32Array(width * classes);
    const bias = Float32Array.from([0, .4, .1, -.2, -.5, .2]);
    // 前缀均值为整数。包含负数最小值 -8 和正数最大值 7。
    for (let i = 0; i < width; i++) table.set(i % 2 ? [4, -4, 3, 1, 1, 8] : [1, 3, -1, 5, 2, 4], i * classes);
    const bytes = encode(table, bias);
    assert.equal(bytes.length, 98328);
    assert.throws(() => classifier(bytes.subarray(1)), /权重长度/);
    const infer = classifier(Buffer.concat([Buffer.alloc(1), bytes]).subarray(1));
    for (const text of ['US–UK 🤝', '¿Por qué?', 'Área de trabalho', 'mise à jour', '東京']) {
        const tokens = words(text);
        const r = infer(tokens);
        const expected = forward(features(tokens), table, bias, new Float64Array(classes));
        for (let i = 1; i < classes; i++) assert.ok(Math.abs((r[i] - r[0]) - (expected[i] - expected[0])) < 1e-10);
    }
    assert.deepEqual(infer(words('A\u0301rea')), infer(words('ÁREA')));
});
