import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../language/v2/banks.mjs';
import { classes, latin } from './latin.mjs';
import { ROOT } from './validation.mjs';
import { classify } from './evidence.mjs';
import { defaults, load, resources } from './pipeline.mjs';
import { forward, hiddenSize, inputSize, parameters, signals } from './calibrate.mjs';
import { priorityArg } from './latin-training.mjs';

const priority = priorityArg();
const options = {...defaults, weight: .6, bias: -.4, compact: true, priority};
const models = load(resources(options));
const data = readFileSync(resolve(ROOT, 'open/calibration.jsonl'));
assert.equal(hash(data), '18fe8bf3413c7d84248fac17d3c655364a23fba0f9d5c7f08bce923e8f97c495');
const train = [], check = [], counts = new Uint32Array(classes);
for (const line of data.toString().trimEnd().split('\n')) {
    const {text, lang, group} = JSON.parse(line);
    const target = latin.indexOf(lang);
    if (target < 0 || /[^\p{Script=Latin}\P{L}]/u.test(text)) continue;
    const base = classify(text, models, options);
    if (base.length >= 60 || !base.scores) continue;
    const validation = group.startsWith('ui/0');
    if (!validation) counts[target]++;
    if (base.margin > 8) continue;
    const x = signals(text, models, base);
    (validation ? check : train).push({target, x, base});
}
const params = new Float32Array(parameters);
let state = 97123;
const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
for (let i = 0; i < parameters; i++) params[i] = (random() - .5) * .32;
const hidden = new Float64Array(hiddenSize), logits = new Float64Array(classes);
const order = Uint32Array.from(train.keys());
const start = (inputSize + 1) * hiddenSize, avg = counts.reduce((a, b) => a + b) / classes;
for (const rate of [.02, .02, .012, .012, .008, .008, .006, .004, .003, .002, .001]) {
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    for (const index of order) {
        const {target, x, base} = train[index];
        forward(params, x, hidden, logits);
        const step = rate * avg / counts[target];
        for (let k = 0; k < classes; k++) logits[k] += base.scores[k];
        const max = Math.max(...logits);
        let total = 0;
        for (let k = 0; k < classes; k++) total += (logits[k] = Math.exp(logits[k] - max));
        for (let k = 0; k < classes; k++) {
            logits[k] = step * (Number(target === k) - logits[k] / total);
            params[start + k] += logits[k];
        }
        for (let h = 0; h < hiddenSize; h++) {
            let gradient = 0;
            for (let k = 0; k < classes; k++) {
                const off = start + (h + 1) * classes + k;
                gradient += logits[k] * params[off];
                params[off] += logits[k] * hidden[h];
            }
            const adjust = gradient * (1 - hidden[h] ** 2);
            params[h] += adjust;
            for (let i = 0; i < inputSize; i++) params[(i + 1) * hiddenSize + h] += adjust * x[i];
        }
    }
}
const bytes = Buffer.alloc(parameters * 4);
params.forEach((v, i) => bytes.writeFloatLE(v, i * 4));
const path = resolve(ROOT, priority ? priority + '-nn.bin' : 'calibration.bin');
if (process.argv.includes('--check')) assert.equal(hash(bytes), hash(readFileSync(path)));
else writeFileSync(path, bytes);
let before = 0, after = 0, cases = 0;
for (const {target, x, base} of check) {
    if (base.margin > 3.5) continue;
    forward(params, x, hidden, logits);
    for (let k = 0; k < classes; k++) logits[k] += base.scores[k];
    before += Number(base.lang !== latin[target]);
    after += Number(logits.indexOf(Math.max(...logits)) !== target);
    cases++;
}
console.log(JSON.stringify({train: train.length, check: {cases, before, after}, bytes: bytes.length, sha256: hash(bytes)}));
