import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../../language/v2/banks.mjs';
import { documents } from '../latin-training.mjs';
import { ROOT } from '../validation.mjs';
import { encode, features, width } from './cyr-short.mjs';

const samples = [];
function add(text, lang, weight) {
    const ids = Uint16Array.from(features(text));
    if (ids.length) samples.push({ids, y: Number(lang === 'ru'), weight});
}

for await (const {text, lang, file} of documents()) {
    if (!['ru', 'uk'].includes(lang) || text.length > 160 || /[іїєґёыэъ]/iu.test(text)) continue;
    add(text, lang, file.includes('v1/') ? .5 : 1);
}
const natural = samples.length;
for (const lang of ['ru', 'uk']) {
    const lines = readFileSync(resolve(ROOT, 'open/freq-' + lang + '.tsv'), 'utf8').trimEnd().split('\n');
    let n = 0;
    for (const row of lines) {
        const [word, freq] = row.split('\t');
        if (!/^\p{Script=Cyrillic}{2,}$/u.test(word) || /[іїєґёыэъ]/iu.test(word)) continue;
        add(word, lang, Math.max(.25, Math.min(1.5, (800 - Number(freq)) / 260)));
        if (++n === 80000) break;
    }
    assert.equal(n, 80000);
}

const table = new Float32Array(width);
let bias = 0, rng = 937;
const order = Uint32Array.from(samples.keys());
const positive = samples.reduce((n, r) => n + r.y, 0);
const weights = [samples.length - positive, positive].map(n => samples.length / (2 * n));
for (const rate of [.35, .28, .22, .15, .1, .08, .05, .03, .02, .01]) {
    for (let i = order.length - 1; i > 0; i--) {
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
        const j = Math.floor(rng / 2 ** 32 * (i + 1));
        [order[j], order[i]] = [order[i], order[j]];
    }
    for (const i of order) {
        const {ids, y, weight} = samples[i];
        let sum = 0;
        for (let j = 0; j < ids.length; j++) sum += table[ids[j]];
        const d = 1 / Math.sqrt(ids.length);
        const error = rate * weights[y] * weight * (y - 1 / (1 + Math.exp(-(bias + sum * d))));
        for (let j = 0; j < ids.length; j++) table[ids[j]] += error * d;
        bias += error * .06;
    }
}

const data = encode(table, bias);
const path = resolve(ROOT, 'search/cyr-short.bin');
if (process.argv.includes('--check')) assert.equal(hash(data), hash(readFileSync(path)));
else writeFileSync(path, data);
console.log({natural, total: samples.length, bytes: data.length, sha256: hash(data)});
