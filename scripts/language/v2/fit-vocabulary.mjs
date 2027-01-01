import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readBank } from '../generator.mjs';
import { ROOT, hash } from './banks.mjs';
import { fit } from './vocabulary.mjs';

function* training() {
    yield* readBank('train');
    const extra = readFileSync(resolve(ROOT, 'open/train.jsonl'));
    assert.equal(hash(extra), '32801394cc7e577e712dd4375cdedb49a254396fadc11a0f16a121fa8309affa');
    for (const line of extra.toString().trimEnd().split('\n')) yield JSON.parse(line);
}

const bytes = fit(training());
const path = resolve(ROOT, 'vocabulary.bin');
if (process.argv.includes('--check')) assert.deepEqual(bytes, new Uint8Array(readFileSync(path)));
else writeFileSync(path, bytes);
console.log(bytes.length, hash(bytes));
