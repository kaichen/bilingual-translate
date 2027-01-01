import test from 'node:test';
import assert from 'node:assert/strict';
import { key, lexicon } from './lexicon.mjs';
import { pack } from './train-lexicon.mjs';

test('压缩词表处理空桶、同桶查找和训练键冲突，支持非对齐缓冲区', () => {
    const costs = Float64Array.from([0, 16, 32, 48, 64, 80]);
    const ranked = ['alphabet', 'bêta', 'lune', 'luna'].map(word => ({hash: key(word), costs}));
    ranked.splice(1, 0, {...ranked[0], costs: costs.slice().reverse()});
    ranked.push({hash: ranked[0].hash ^ 1, costs});
    const bytes = pack(ranked, 5);
    const lookup = lexicon(Buffer.concat([Buffer.alloc(1), bytes]).subarray(1));
    for (const word of ['alphabet', 'bêta', 'lune', 'luna']) assert.deepEqual([...lookup(word)], [...costs]);
    assert.equal(lookup('unlisted'), undefined);
    assert.throws(() => lexicon(bytes.subarray(0, bytes.length - 3)), /长度不符/);
});
