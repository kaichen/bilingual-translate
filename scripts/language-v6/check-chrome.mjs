import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkChrome } from '../language-v4/check-chrome.mjs';
import { manifest } from './experiment.mjs';
import * as pipeline from './pipeline.mjs';

const current = manifest();
let name = process.argv[2];
if (name === 'h' || name === 'i') {
    const saved = JSON.parse(readFileSync(resolve(import.meta.dirname, 'freeze-' + name + '.json')));
    assert.equal(saved.wave, name);
    for (const [k, v] of Object.entries(current)) assert.deepEqual(saved[k], v);
    name = saved.winner;
}
assert.ok(Object.hasOwn(current.registry, name), '需要冻结批次或开放候选');
await checkChrome(name, current, pipeline, resolve(import.meta.dirname, 'pipeline.mjs'));
