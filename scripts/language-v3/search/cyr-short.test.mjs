import assert from 'node:assert/strict';
import test from 'node:test';
import { create, features, encode, width } from './cyr-short.mjs';

test('四个有符号系数打入三字节，非对齐读取与逐项计算一致', () => {
    const weights = Float32Array.from({length: width}, (_, i) => ((i * 11) % 63) - 31);
    const bytes = encode(weights, .25);
    const infer = create(Buffer.concat([Buffer.alloc(1), bytes]).subarray(1));
    assert.throws(() => create(bytes.subarray(0, -1)), /长度不符/);
    const previous = {lang: 'uk', signed: -1};
    for (const text of ['панель', 'клавиша', 'Экран', 'звук и видео', 'блок ABC модуль']) {
        if (/э/iu.test(text)) {
            assert.equal(infer(text, previous).lang, 'ru');
            continue;
        }
        const ids = features(text);
        const expected = .75 + ids.reduce((n, i) => n + weights[i], 0) / Math.sqrt(ids.length);
        assert.equal(infer(text, previous).signed, expected);
    }
    assert.equal(infer('підтримка', {lang: 'ru'}).lang, 'uk');
    assert.equal(infer('設定', {lang: 'ja'}).lang, 'ja');
});
