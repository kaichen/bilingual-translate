// 只有 final 会打开留出分区。冻结记录只含摘要与计数，不含文本或模型权重。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './generator.mjs';
import { checkBaseline } from './check-baseline.mjs';
import { baseline, development, evaluate, production } from './evaluate.mjs';
import { create } from './decision.mjs';
import { holdout } from './holdout.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const files = ['baseline.json', 'check-baseline.mjs', 'sources.json', 'corpus.py', 'unseen.py',
    'holdout.mjs', 'experiment.mjs', 'decision.mjs', 'compact.mjs', 'train_compact.py',
    'search/code.mjs', 'search/common.mjs', 'search/evidence.mjs', 'search/split.mjs', 'search/train.py'];
const assets = ['search/code.bin', 'wide-linear.bin', 'tiny.bin', 'compact.bin'];
const controls = ['rules', 'stats', 'wide-linear', 'tiny', 'compact'];
const grid = [0.5, 1, 2, 4, 6].flatMap(t => [0, 1, 2, 4].map(w => 'blend-' + t + '-' + w));

function manifest() {
    const sources = Object.fromEntries(files.map(file => [file, hash(readFileSync(resolve(import.meta.dirname, file)))]));
    const weights = Object.fromEntries(assets.map(file => {
        const data = readFileSync(resolve(ROOT, file));
        return [file, { bytes: data.length, sha256: hash(data) }];
    }));
    return { sources, weights };
}

function bytes(name, weights) {
    if (name === 'rules') return 0;
    if (name === 'stats') return weights['search/code.bin'].bytes;
    if (name.startsWith('blend-')) return weights['wide-linear.bin'].bytes + weights['tiny.bin'].bytes;
    return weights[name + '.bin'].bytes;
}

export function choose(scores, b0, maxRate = 1) {
    const eligible = Object.entries(scores).filter(([, row]) => row.fast && row.bytes <= 256 * 1024 &&
        row.routed <= b0.cases * maxRate && row.missed <= b0.missed &&
        row.redundant <= b0.redundant && row.outside <= b0.outside);
    if (!eligible.length) throw new Error('无合格候选');
    eligible.sort(([, a], [, b]) => b.correct - a.correct || a.missed - b.missed ||
        a.routed - b.routed || a.bytes - b.bytes);
    return eligible[0][0];
}

function select(api, frozen) {
    const rows = development();
    const b0 = evaluate(rows, baseline(api));
    const scores = {};
    for (const name of [...controls, ...grid]) {
        const { report: { total, latencyUs }, outcomes } = evaluate(rows, create(api, name), b0.outcomes);
        const { correct, missed, redundant, outside, routed, nnCalls, fixed, regressed } = total;
        scores[name] = { correct, missed, redundant, outside, routed, nnCalls, fixed, regressed,
            bytes: bytes(name, frozen.weights), fast: latencyUs.p99 < 1000, digest: hash(outcomes) };
    }
    const best = choose(scores, b0.report.total);
    const budget = choose(scores, b0.report.total, 0.10);
    return { ...frozen, best, budget, scores };
}

export function paired(reference, actual) {
    assert.equal(reference.length, actual.length);
    let fixed = 0, regressed = 0;
    for (let i = 0; i < reference.length; i++) {
        if (reference[i] < actual[i]) fixed++;
        if (reference[i] > actual[i]) regressed++;
    }
    return { fixed, regressed };
}

function score(api, rows, names) {
    const original = evaluate(rows, baseline(api));
    const results = { baseline: { ...original.report, digest: hash(original.outcomes) } };
    const predictions = new Map();
    for (const name of names) {
        const start = performance.now();
        const model = create(api, name);
        const initMs = +(performance.now() - start).toFixed(3);
        const { report, outcomes } = evaluate(rows, model, original.outcomes);
        results[name] = { ...report, initMs, digest: hash(outcomes) };
        predictions.set(name, outcomes);
    }
    for (const [name, outcomes] of predictions) {
        results[name].vsLinear = paired(predictions.get('wide-linear'), outcomes);
    }
    return { inputs: hash(JSON.stringify(rows)), results };
}

async function run(mode) {
    if (!['select', 'verify', 'final'].includes(mode)) throw new Error('用法：experiment.mjs select|verify|final');
    const current = manifest();
    const saved = mode === 'select' ? null : JSON.parse(readFileSync(resolve(import.meta.dirname, 'selection.json')));
    if (saved) {
        assert.deepEqual(current.sources, saved.sources, '冻结后源码已变化');
        assert.deepEqual(current.weights, saved.weights, '冻结后权重已变化');
    }
    await checkBaseline();
    const api = await production('utils/common.ts');
    const selected = select(api, current);
    if (!saved) return selected;
    assert.deepEqual(selected, saved, '候选重放与冻结记录不符');
    const { best, budget } = saved;
    if (mode === 'verify') return { best, budget, checked: Object.keys(saved.scores).length };
    const names = new Set([...controls, best, budget]);
    const reports = {};
    for (const [bank, rows] of Object.entries(holdout())) reports[bank] = score(api, rows, names);
    return { node: process.version, best, budget, reports };
}

if (import.meta.main) console.log(JSON.stringify(await run(process.argv[2]), null, 2));
