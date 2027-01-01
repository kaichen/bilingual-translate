import assert from 'node:assert/strict';
import test from 'node:test';
import { confirm } from './experiment.mjs';

test('失败后改名不能算新配置，达标后须原样复核权重和实现', () => {
    const slot = {options: {cutoff: 1}, keys: ['a'], bytes: 10};
    const frozen = {wave: 'e', winner: 'old', registry: {old: slot}, weights: {a: 'ws'}};
    const next = {wave: 'f', winner: 'new', registry: {new: {...slot}}, weights: {a: 'ws'}};
    assert.throws(() => confirm({release: false, frozen}, next));
    confirm({release: true, frozen}, next);
    assert.throws(() => confirm({release: true, frozen}, {...next, weights: {a: 'delta'}}));
    const change = {...next, registry: {new: {...slot, options: {cutoff: 2}}}};
    confirm({release: false, frozen}, change);
    assert.throws(() => confirm({release: true, frozen}, change));
    confirm({release: true, frozen: next}, {...next, wave: 'g'});
    assert.throws(() => confirm({release: true, frozen: next}, {...next, wave: 'g', sources: 'diff'}));
});
