import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { hash } from '../language/v2/banks.mjs';
import { ROOT } from './validation.mjs';
import { samples } from './latin-training.mjs';
import { classes, encode, features, forward, width } from './latin.mjs';

const rows = [];
for await (const {k, tokens, file} of samples(160)) {
    const scale = file.includes('v1/') ? .45 : file === 'open/media' ? 2 : 1;
    rows.push({k, ids: Uint16Array.from(features(tokens)), scale});
}
const weights = new Float32Array(width * classes), bias = new Float32Array(classes);
const scores = new Float64Array(classes), gradient = new Float64Array(classes);
const order = Uint32Array.from(rows.keys());
let state = 1705;
for (const rate of [.34, .24, .18, .12, .08, .05, .025, .01]) {
    for (let i = order.length - 1; i > 0; i--) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const j = Math.floor(state / 2 ** 32 * (i + 1));
        [order[j], order[i]] = [order[i], order[j]];
    }
    for (const index of order) {
        const {k, ids, scale} = rows[index];
        forward(ids, weights, bias, scores);
        let max = -Infinity, total = 0;
        for (let j = 0; j < classes; j++) max = Math.max(max, scores[j]);
        for (let j = 0; j < classes; j++) total += (scores[j] = Math.exp(scores[j] - max));
        const step = rate * scale / Math.sqrt(ids.length);
        for (let j = 0; j < classes; j++) {
            const err = Number(j === k) - scores[j] / total;
            gradient[j] = err * step;
            bias[j] += err * rate * .045;
        }
        for (let i = 0; i < ids.length; i++) {
            const start = ids[i] * classes;
            for (let j = 0; j < classes; j++) weights[start + j] += gradient[j];
        }
    }
}
const data = encode(weights, bias);
const path = resolve(ROOT, 'latin.bin');
if (process.argv.includes('--check')) assert.equal(hash(data), hash(readFileSync(path)));
else writeFileSync(path, data);
console.log(JSON.stringify({rows: rows.length, bytes: data.length, sha256: hash(data)}));
