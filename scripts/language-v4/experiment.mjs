// 选择、验证与盲测都先独立复算开发结果。只允许 final 在校验已提交记录并锁定后加载新分区。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBaseline } from '../language/check-baseline.mjs';
import { baseline, production } from '../language/evaluate.mjs';
import { paired } from '../language/experiment.mjs';
import { create as first } from '../language/decision.mjs';
import { create as second } from '../language/v2/pipeline.mjs';
import { hash, primary } from '../language/v2/banks.mjs';
import { gates } from '../language-v3/gates.mjs';
import { size, study } from '../language-v3/compare.mjs';
import { manifest as previous, reserve } from '../language-v3/experiment.mjs';
import { create as third } from '../language-v3/pipeline.mjs';
import { open, blind, root } from './banks.mjs';
import { candidates, create, resources } from './pipeline.mjs';
import { measure, select } from './rank.mjs';

const dir = 'scripts/language-v4/';
const file = (kind, wave) => dir + kind + '-' + wave + '.json';
const encode = obj => JSON.stringify(obj, null, 2) + '\n';
const map = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]));
const fields = ['correct', 'missed', 'redundant', 'outside', 'routed', 'nnCalls', 'outcomes'];
const history = {
    'freeze-b': 'aad5b83d2d7341302c6326715f67cb68bc82121dedc0f4d15c578a0a521a6568',
    'result-b': 'e186e31909712c6b2407db09f856a2c3c3d6904be8f4792b38816d0f7e29926a',
    'freeze-c': '1e93b09f4512bb98567ae3a5be7532f7af3671d4f8da258adbb14cc64a98fc65',
    'result-c': 'a289f1b4371731fbb301f9db21701299f315a22047381ca01a4883051aaf2d1c',
};

export function manifest() {
    const old = map(history, (sha, key) => {
        const data = readFileSync('scripts/language-v3/' + key + '.json');
        assert.equal(hash(data), sha);
        return JSON.parse(data);
    });
    const frozen = old['freeze-c'];
    for (const [k, value] of Object.entries(previous())) assert.deepEqual(value, frozen[k]);
    const paths = readdirSync(dir, {recursive: true}).filter(name =>
        /\.(mjs|py|json)$/.test(name) && !/^(freeze|result)-[de]\.json$/.test(name)).sort();
    const sources = hash(JSON.stringify(paths.map(p => [p, hash(readFileSync(dir + p))])));
    const weights = {};
    const registry = map(candidates, options => {
        const data = resources(options);
        for (const [k, v] of Object.entries(data)) {
            const digest = {sha256: hash(v), bytes: v.byteLength};
            if (weights[k] || frozen.weights[k]) assert.deepEqual(digest, weights[k] ?? frozen.weights[k]);
            weights[k] = digest;
        }
        return {options, keys: Object.keys(data), bytes: size(data)};
    });
    return {sources, history, control: frozen.candidates[frozen.winner].options, weights, registry};
}

export function score(rows, models) {
    const predictions = {};
    return map(models, (model, name) => {
        const {outcomes, total, suites} = study(rows, model, predictions.B0);
        const result = {...total, outcomes: hash(outcomes)};
        if (suites.boundary) {
            result.regression = ['boundary', 'inline', 'split'].reduce((n, k) => n + suites[k].correct, 0);
        }
        for (const [old, tag] of [['v1', 'vsV1'], ['v2', 'vsV2'], ['regional', 'vsC']]) {
            if (predictions[old]) result[tag] = paired(predictions[old], outcomes);
        }
        predictions[name] = outcomes;
        return result;
    });
}

export async function choose(api, wave, snapshot, names = Object.keys(candidates)) {
    const models = {B0: baseline(api), regional: third(api, snapshot.control)};
    for (const name of names) {
        const {options} = snapshot.registry[name];
        models[name] = create(resources(options), options);
    }
    const reports = {};
    const inputs = map(await open(), (rows, key) => {
        const scores = reports[key] = score(rows, models);
        const {cases, translate, target, excluded} = scores.B0;
        return {cases, translate, target, excluded, digest: hash(JSON.stringify(rows)),
            counts: map(scores, row => fields.map(k => row[k]))};
    });
    const base = map(reports, group => group.B0);
    const ranks = Object.fromEntries(names.map(name => [name,
        measure(map(reports, group => group[name]), base, snapshot.registry[name].bytes, name)]));
    const winner = select(ranks);
    const regression = reports.legacy[winner].regression;
    return {wave, ...snapshot, winner, ranks, regression, fields, inputs};
}

export function confirm(prior, next) {
    assert.equal(next.wave, 'e');
    const digest = hash(encode({...next, wave: 'd'}));
    if (prior.release) assert.equal(digest, prior.freeze, 'D 通过后必须原样确认 E');
    else assert.notEqual(digest, prior.freeze, 'D 未通过，须在开放组改进后再冻结');
}

export function committed(path) {
    const data = readFileSync(path);
    assert.deepEqual(data, execFileSync('git', ['show', 'HEAD:' + path]), '记录未提交 ' + path);
    return data;
}

async function final(api, {wave, registry, winner, control}, freeze) {
    const {options, bytes} = registry[winner];
    const models = {B0: baseline(api), v1: first(api, 'blend-2-0'), v2: second(api, 'han2'),
        regional: third(api, control), [winner]: create(resources(options), options)};
    const reports = map(await blind(wave), rows => {
        const scores = score(rows, models);
        const t = scores[winner];
        return {digest: hash(JSON.stringify(rows)), scores, ...gates(t, scores.B0, bytes, t.p99Us)};
    });
    const release = primary.every(name => reports[name].release);
    return {wave, freeze, winner, bytes, node: process.version, release, reports};
}

export async function run(mode, wave) {
    assert.ok(['select', 'verify', 'final'].includes(mode) && ['d', 'e'].includes(wave),
        '用法：experiment.mjs select|verify|final d|e');
    const path = file('freeze', wave), output = resolve(root, 'holdout-' + wave + '.json');
    let prior;
    if (wave === 'e') {
        prior = JSON.parse(committed(file('result', 'd')));
        assert.equal(prior.wave, 'd');
        assert.equal(prior.freeze, hash(committed(file('freeze', 'd'))));
    }
    if (mode === 'select') assert.ok(!existsSync(path), '不得覆盖冻结记录');
    const saved = mode === 'select' ? null : mode === 'final' ? committed(path) : readFileSync(path);
    const current = manifest();
    if (saved) {
        const frozen = JSON.parse(saved);
        for (const [k, value] of Object.entries(current)) assert.deepEqual(frozen[k], value, '冻结摘要变化 ' + k);
    }
    await checkBaseline();
    const api = await production('utils/common.ts');
    const selected = await choose(api, wave, current);
    if (prior) confirm(prior, selected);
    assert.deepEqual(current, manifest(), '运行期间文件发生变化');
    if (saved) assert.deepEqual(JSON.parse(saved), selected, '开放集重放不符');
    else writeFileSync(path, encode(selected), {flag: 'wx'});
    const {winner, ranks} = selected;
    if (mode !== 'final') return {mode, wave, winner, ...ranks[winner]};
    const freeze = hash(saved);
    reserve(output + '.lock', freeze, [output, file('result', wave)]);
    const result = await final(api, selected, freeze);
    writeFileSync(output, encode(result), {flag: 'wx'});
    return {mode, wave, winner, freeze, release: result.release, output};
}

if (import.meta.main) console.log(await run(...process.argv.slice(2)));
