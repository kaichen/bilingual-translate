import assert from 'node:assert/strict';
import test from 'node:test';
import { calibrator, parameters, inputSize, hiddenSize } from './calibrate.mjs';
import { compose, defaults } from './pipeline.mjs';

test('只复核低分差语段，按实际调用计数，复核后重新比较来源和目标', () => {
    const bytes = Buffer.alloc(parameters * 4);
    assert.throws(() => calibrator(bytes.subarray(1)), /长度/);
    const models = {
        latin: words => Float64Array.from([words[0] === 'clear' ? 12 : 1, 0, -4, -4, -4, -4]),
        lookup: () => undefined,
        profile: () => ({words: 0, frequent: 0, grams: 0}),
        review: calibrator(bytes),
    };
    const text = 'Open Clear File';
    const slots = [{start: 0, end: 4}, {start: 5, end: 10}, {start: 11, end: 15}];
    const input = {text, slots, to: 'en', sources: []};
    const ordinary = compose(models, defaults);
    assert.deepEqual(ordinary.predict(input), {ranges: [], nn: 0});
    const config = {...defaults, route: 3.5};
    const neutral = compose(models, config);
    assert.deepEqual(neutral.predict(input), {ranges: [], nn: 2});
    // 只改变输出层法语偏置，两个低置信槽应改判，明确的中间槽不受影响。
    const start = (inputSize + 1) * hiddenSize;
    bytes.writeFloatLE(4, (start + 1) * 4);
    const adjusted = compose({...models, review: calibrator(bytes)}, config);
    assert.deepEqual(adjusted.predict(input), {ranges: [[0, 4], [11, 15]], nn: 2});
    assert.deepEqual(adjusted.predict({...input, sources: ['ru']}), {ranges: [], nn: 2});
});
