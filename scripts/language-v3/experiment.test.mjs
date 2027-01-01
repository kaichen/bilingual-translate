import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { example } from '../language/generator.mjs';
import { hash } from '../language/v2/banks.mjs';
import { confirmation, reserve, run, score } from './experiment.mjs';

test('A 不参与重测，B 达标后 C 只允许改变批次', async () => {
    await assert.rejects(run('final', 'a'), /用法/);
    const b = {wave: 'b', winner: 'chosen', weights: {table: 'abc'}};
    const previous = {release: true, freeze: hash(JSON.stringify(b, null, 2) + '\n')};
    const c = {...b, wave: 'c'};
    confirmation(previous, c);
    assert.throws(() => confirmation(previous, {...c, weights: {table: 'def'}}), /原样确认/);
    assert.throws(() => confirmation(previous, {...c, winner: 'other'}), /原样确认/);
    confirmation({...previous, release: false}, {...c, winner: 'other'});
});

test('已有结果和并发首次评分均不能打开同一批两次', t => {
    const dir = mkdtempSync(join(tmpdir(), 'language-lock-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const path = join(dir, 'reserve');
    assert.throws(() => reserve(path, 'second', [dir]), /已有结果/);
    reserve(path, 'first', []);
    assert.throws(() => reserve(path, 'second', []), {code: 'EEXIST'});
    assert.equal(readFileSync(path, 'utf8'), 'first\n');
});

test('同一方案逐例配对，对照组的修复和退化分别计数', () => {
    const rows = ['en', 'fr'].map(lang => example(lang, 'sample', [{text: 'Text', lang}], {to: 'en'}));
    const all = {predict: () => ({ranges: [[0, 4]], nn: 0})};
    const none = {predict: () => ({ranges: [], nn: 0})};
    const data = score(rows, {B0: all, v1: none, v2: all, chosen: none});
    assert.deepEqual(data.chosen.vsV1, {fixed: 0, regressed: 0});
    assert.deepEqual(data.chosen.vsV2, {fixed: 1, regressed: 1});
    assert.equal(data.chosen.missed, 1);
    assert.equal(data.chosen.redundant, 0);
    assert.equal(data.chosen.target, 1);
    assert.equal(data.chosen.translate, 1);
});
