import test from 'node:test';
import assert from 'node:assert/strict';
import { key, lexicon, supportsTarget } from './lexicon.mjs';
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

test('辨识度相同的异语词互相抵消，不修改指向模型的 Buffer', () => {
    const entries = {outil: Buffer.from([120, 0, 120, 120, 120, 120]),
        tool: Buffer.from([0, 120, 120, 120, 120, 120]), id: Buffer.from([1, 3, 5, 7, 9, 11])};
    const lookup = word => entries[word];
    const before = Buffer.from(entries.outil);
    assert.equal(supportsTarget('Neologism outil', lookup, 1), true);
    assert.equal(supportsTarget('outil tool', lookup, 1), false);
    assert.equal(supportsTarget('tool outil', lookup, 0), false);
    assert.equal(supportsTarget('ID', lookup, 1), true);
    assert.equal(supportsTarget('ID inédit', lookup, 1), false);
    assert.deepEqual(entries.outil, before);
});
