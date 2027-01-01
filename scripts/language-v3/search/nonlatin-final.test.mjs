import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from './nonlatin-final.mjs';
import { SIZE, features } from './chargram.mjs';
test('相邻字符特征不跨其他文字体系，权重长度严格校验', () => {
    assert.equal(features('中文', 'han').length, 3);
    assert.equal(features('中 X 文', 'han').length, 2);
    assert.throws(() => create(Buffer.alloc(8)), /权重长度/);
});
test('假名、韩文和未知字系按独立文字证据处理', () => {
    const bytes = Buffer.alloc(SIZE * 2 + 16);
    const classify = create(bytes);
    assert.deepEqual(classify('日本語です'), { lang: 'ja', margin: 64, nn: 0 });
    assert.deepEqual(classify('한국어'), { lang: 'ko', margin: 64, nn: 0 });
    assert.deepEqual(classify('مرحبا'), { lang: undefined, margin: 0, nn: 0 });
    const result = classify('中文');
    assert.equal(result.lang, 'zh-Hans');
    assert.equal(result.margin, 2);
    assert.equal(result.nn, 0);
});
