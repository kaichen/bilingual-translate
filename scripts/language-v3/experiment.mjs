// 选型和复核只重放开放输入。只有锁定已提交记录的 final 可以评分指定批次。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBaseline } from '../language/check-baseline.mjs';
import { baseline, development, production } from '../language/evaluate.mjs';
import { paired } from '../language/experiment.mjs';
import { create as v1 } from '../language/decision.mjs';
import { create as v2 } from '../language/v2/pipeline.mjs';
import { hash, primary, suites } from '../language/v2/banks.mjs';
import { ROOT } from './validation.mjs';
import { gates, rank, select } from './gates.mjs';
import { size, study } from './compare.mjs';
import { compose, load, resources } from './pipeline.mjs';
import { variants } from './variants.mjs';

const folder = 'scripts/language-v3/';
const file = (kind, wave) => folder + kind + '-' + wave + '.json';
const historical = {
    'freeze-a': 'fdda10c5e1554442a3ae001412de8bf90c46c3eff70f4c989132935b30b572d3',
    'result-a': '3cbd25fb058ddaf418841f67750c859a15d17434093dd2ff28348a6d796d863a',
};
const digest = bytes => ({bytes: bytes.byteLength, sha256: hash(bytes)});
const entries = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]));
const stringify = obj => JSON.stringify(obj, null, 2) + '\n';
const fields = ['correct', 'missed', 'redundant', 'outside', 'routed', 'nnCalls', 'outcomes'];

export function manifest() {
    const paths = ['package.json', 'pnpm-lock.yaml'];
    for (const dir of ['entrypoints', 'scripts/language', 'scripts/language-v3']) {
        for (const name of readdirSync(dir, {recursive: true})) {
            if (!/\.(?:tsx?|mjs|py|json)$/.test(name) ||
                (dir === 'scripts/language-v3' && /^(freeze|result)-[bc]\.json$/.test(name))) continue;
            paths.push(dir + '/' + name);
        }
    }
    const sources = hash(JSON.stringify(paths.sort().map(p => [p, hash(readFileSync(p))])));
    for (const [name, sha] of Object.entries(historical)) {
        assert.equal(hash(readFileSync('scripts/language/v2/' + name + '.json')), sha, 'v2 冻结记录变化');
    }
    const saved = JSON.parse(readFileSync('scripts/language/v2/freeze-a.json'));
    for (const [name, info] of Object.entries(saved.weights)) {
        const version = ['domain', 'vocabulary'].includes(name) ? 'v2' : 'v1';
        assert.deepEqual(digest(readFileSync(resolve(ROOT, '../language-' + version, name + '.bin'))), info);
    }
    const weights = {}, candidates = entries(variants, options => {
        const data = resources(options);
        for (const [key, bytes] of Object.entries(data)) {
            const value = digest(bytes);
            if (weights[key]) assert.deepEqual(value, weights[key], '同名资源内容不一致');
            weights[key] = value;
        }
        return {options, keys: Object.keys(data), bytes: size(data)};
    });
    return {sources, historical, weights, candidates};
}

function baselines(api) {
    return {B0: baseline(api), v1: v1(api, 'blend-2-0'), v2: v2(api, 'han2')};
}

export function score(rows, models) {
    const predictions = {};
    return entries(models, (runner, name) => {
        const {total, outcomes, suites} = study(rows, runner, predictions.B0);
        predictions[name] = outcomes;
        const stats = {...total, outcomes: hash(outcomes)};
        if (suites.boundary) {
            stats.regression = ['boundary', 'inline', 'split'].reduce((n, k) => n + suites[k].correct, 0);
        }
        if (!['B0', 'v1', 'v2'].includes(name)) {
            stats.vsV1 = paired(predictions.v1, outcomes);
            stats.vsV2 = paired(predictions.v2, outcomes);
        }
        return stats;
    });
}

export async function choose(api, wave, current) {
    const runners = {...baselines(api), ...entries(variants, v => compose(load(resources(v)), v))};
    const results = {}, open = {...await suites(), legacy: development()};
    const inputs = entries(open, (rows, key) => {
        const scores = results[key] = score(rows, runners);
        const {cases, translate, target, excluded} = scores.B0;
        return {cases, translate, target, excluded, digest: hash(JSON.stringify(rows)),
            counts: entries(scores, t => fields.map(k => t[k]))};
    });
    // 计时参与门槛判断，重放只比是否通过，避免把调度抖动当成模型变化。
    const base = entries(results, row => row.B0);
    const ranks = entries(current.candidates, ({bytes}, name) =>
        rank(entries(results, row => row[name]), base, bytes));
    const winner = select(ranks);
    const regression = results.legacy[winner].regression;
    assert.equal(regression, 320, '固定回归未通过');
    return {wave, ...current, winner, ranks, regression, fields, inputs};
}

export function confirmation(previous, next) {
    if (!previous.release) return;
    assert.equal(next.wave, 'c');
    assert.equal(hash(stringify({...next, wave: 'b'})), previous.freeze, 'B 达标后 C 必须原样确认');
}

function committed(path) {
    const bytes = readFileSync(path);
    assert.deepEqual(execFileSync('git', ['show', 'HEAD:' + path]), bytes, '必须提交同一份记录 ' + path);
    return bytes;
}

export function reserve(path, freeze, outputs) {
    assert.ok(!outputs.some(output => existsSync(output)), '该批次已有结果');
    writeFileSync(path, freeze + '\n', {flag: 'wx'});
}

async function final(api, {wave, winner, candidates}, freeze) {
    const {options, bytes} = candidates[winner];
    const models = {...baselines(api), [winner]: compose(load(resources(options)), options)};
    const reports = entries(await suites(wave), rows => {
        const scores = score(rows, models), t = scores[winner];
        return {digest: hash(JSON.stringify(rows)), scores, ...gates(t, scores.B0, bytes, t.p99Us)};
    });
    const release = primary.every(key => reports[key].release);
    return {wave, freeze, winner, bytes, node: process.version, release, reports};
}

export async function run(mode, wave) {
    if (!['select', 'verify', 'final'].includes(mode) || !['b', 'c'].includes(wave)) {
        throw new Error('用法：experiment.mjs select|verify|final b|c');
    }
    const path = file('freeze', wave), output = resolve(ROOT, 'holdout-' + wave + '.json');
    let previous;
    if (wave === 'c') {
        previous = JSON.parse(committed(file('result', 'b')));
        assert.equal(previous.wave, 'b');
        assert.equal(previous.freeze, hash(committed(file('freeze', 'b'))));
    }
    if (mode === 'select') assert.ok(!existsSync(path), '不得覆盖冻结记录');
    const saved = mode === 'select' ? null : mode === 'final' ? committed(path) : readFileSync(path);
    const current = manifest();
    if (saved) {
        const frozen = JSON.parse(saved);
        for (const [key, value] of Object.entries(current)) assert.deepEqual(frozen[key], value, '冻结记录不符 ' + key);
    }
    await checkBaseline();
    const api = await production('utils/common.ts');
    const selection = await choose(api, wave, current);
    if (previous) confirmation(previous, selection);
    if (saved) assert.deepEqual(JSON.parse(saved), selection, '开发集重放不符');
    else writeFileSync(path, stringify(selection), {flag: 'wx'});
    const {winner, ranks} = selection;
    if (mode !== 'final') return {mode, wave, winner, ...ranks[winner]};
    const freeze = hash(saved);
    assert.deepEqual(current, manifest(), '重放期间源码或资源发生变化');
    reserve(output + '.lock', freeze, [output, file('result', wave),
        resolve(ROOT, '../language-v2/holdout-' + wave + '.json')]);
    const result = await final(api, selection, freeze);
    writeFileSync(output, stringify(result), {flag: 'wx'});
    return {mode, wave, winner, freeze, release: result.release, output};
}

if (import.meta.main) console.log(await run(...process.argv.slice(2)));
