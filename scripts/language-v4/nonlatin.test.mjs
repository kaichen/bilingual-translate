import assert from 'node:assert/strict';
import test from 'node:test';
import { SIZE } from '../language-v3/search/chargram.mjs';
import { create as previous } from '../language-v3/search/nonlatin-final.mjs';
import { compare } from './pack.mjs';
import { classify, evidence, pack, pairEvidence, pairId, tableSize, unpack } from './nonlatin.mjs';

test('双字表只累计相邻字符，方向抵消且不跨越空格、标点和代理对', () => {
    const data = Buffer.alloc(9);
    data.writeUInt32LE(2 * pairId(0x4e00, 0x4e01) + 1, 1);
    data.writeUInt32LE(2 * pairId(0x4e01, 0x9fff), 5);
    const score = pairEvidence(data.subarray(1));
    assert.equal(score('一丁'), 1);
    assert.equal(score('丁\u9fff'), -1);
    for (const text of ['一丁\u9fff', '一 丁', '一、丁', '一😀丁', '丁一']) assert.equal(score(text), 0);
    assert.throws(() => pairEvidence(data), /长度/);
});

test('稀疏索引保留每个有符号权重和非对齐视图中的元数据', () => {
    const data = Buffer.alloc(SIZE * 2 + 16);
    for (let i = 0; i < 2 * SIZE; i++) if (i % 5) data[i] = i * 13 + 17;
    const view = new DataView(data.buffer, data.byteOffset + SIZE * 2);
    [.1, .25, 1, -1].forEach((n, i) => view.setFloat32(i * 4, n, true));
    const compact = Buffer.concat([Buffer.of(0), pack(data)]).subarray(1);
    const weight = unpack(compact);
    for (let i = 0; i < SIZE * 2; i++) assert.equal(weight(+(i >= SIZE), i % SIZE), data.readInt8(i));
    const next = classify(compact), old = previous(data);
    for (const text of ['Русский', 'Їжак', 'abc Ђема', '手册', '地図を確認', '日本 ABC', '클릭', '١٢٣', 'abc中', '标题😀']) {
        assert.deepEqual(next(text), old(text));
    }
    assert.throws(() => unpack(compact.slice(0, -1)), /长度/);
});

test('词频差异不足、方向抵消或完整长句时不覆盖原有证据', () => {
    const counts = word => {
        const weights = new Float64Array(tableSize * 4);
        for (const ch of word) weights[ch.charCodeAt(0) - 0x4e00]++;
        return {weights, total: word.length};
    };
    const table = compare(counts('电脑'), counts('電脳'));
    assert.equal(evidence('电脑', table), 1);
    assert.equal(evidence('電脳', table), -1);
    for (const text of ['电脳', '共同', '電脳。', '电脑'.repeat(7)]) assert.equal(evidence(text, table), 0);
});
