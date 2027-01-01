// 所有调参输入仅来自开放区。盲测必须先验提交、核对来源、复算选型并取得一次性锁。
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBaseline } from '../language/check-baseline.mjs';
import { baseline, production } from '../language/evaluate.mjs';
import { create as first } from '../language/decision.mjs';
import { create as second } from '../language/v2/pipeline.mjs';
import { hash, primary } from '../language/v2/banks.mjs';
import { gates } from '../language-v3/gates.mjs';
import { size, study } from '../language-v3/compare.mjs';
import { reserve } from '../language-v3/experiment.mjs';
import { create as third } from '../language-v3/pipeline.mjs';
import { paired } from '../language/experiment.mjs';
import { committed, score } from '../language-v4/experiment.mjs';
import { open } from '../language-v4/banks.mjs';
import { manifest as previous } from '../language-v6/experiment.mjs';
import { blind, development, root } from './banks.mjs';
import { finalists as candidates, create, resources } from './pipeline.mjs';
import { rank, rotate, select } from './rank.mjs';

const dir = 'scripts/language-v7/';
const file = (kind, wave) => dir + kind + '-' + wave + '.json';
const encode = obj => JSON.stringify(obj, null, 2) + '\n';
const map = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]));
const fields = ['correct', 'missed', 'redundant', 'outside', 'routed', 'nnCalls', 'outcomes'];
const history = {
    'freeze-h': '8142863d9710d98a5799439811bb5c19d279f61f66e8563df64de406c125d993',
    'freeze-i': '48b607f108ad0122015f770e136583715e5a622dbb5bdd5f65697916eb5b46c0',
    'result-h': '43894bf5cc3eeecc4dd833f652083941776b4c40814aa712bb737420662ede1e',
    'result-i': '8527451d1d5c4b564ceee9f510f8d8c97fd5c9f9dbfb77c2d861179f3ffd2d24',
};

export function manifest() {
    const old = map(history, (sha, key) => {
        const data = committed('scripts/language-v6/' + key + '.json');
        assert.equal(hash(data), sha);
        return JSON.parse(data);
    });
    const frozen = old['freeze-i'];
    for (const [k, value] of Object.entries(previous())) assert.deepEqual(value, frozen[k]);
    const paths = readdirSync(dir, {recursive: true}).filter(name =>
        /\.(mjs|py|json|txt)$/.test(name) && !/^(freeze|result)-[jk]\.json$/.test(name)).sort();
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
    return {sources, history, control: frozen.control, weights, registry};
}

function detector({options}) {
    return create(resources(options), options);
}

export async function choose(api, wave, snapshot) {
    const models = map(snapshot.registry, detector);
    const controls = {B0: baseline(api), regional: third(api, snapshot.control)};
    const reports = {};
    const {known, other, wiki: articles, unknown: projects} = development();
    const stress = {known, other, articles, projects};
    const sets = {...await open(), ...stress};
    const inputs = map(sets, (rows, key) => {
        const scores = reports[key] = score(rows, {...controls, ...models});
        const {cases, translate, target, excluded} = scores.B0;
        return {cases, translate, target, excluded, digest: hash(JSON.stringify(rows)),
            counts: map(scores, row => fields.map(k => row[k]))};
    });
    const rotations = map(models, model => map(stress, rows => rotate(rows, model)));
    const base = map(reports, group => group.B0);
    const ranks = map(snapshot.registry, ({bytes}, name) =>
        rank(map(reports, group => group[name]), base, rotations[name], bytes, name));
    const winner = select(ranks);
    const regression = reports.legacy[winner].regression;
    return {wave, ...snapshot, winner, ranks, regression, fields, inputs, rotations};
}

function prior(wave) {
    const prev = wave === 'j' ? 'i' : 'j';
    const path = kind => prev === 'i' ? 'scripts/language-v6/' + kind + '-i.json' : file(kind, prev);
    const saved = committed(path('freeze')), result = JSON.parse(committed(path('result')));
    const frozen = JSON.parse(saved);
    assert.equal(result.wave, prev);
    assert.equal(result.freeze, hash(saved));
    assert.equal(result.winner, frozen.winner);
    return {release: result.release, frozen};
}

export function confirm({release, frozen}, next) {
    const before = frozen.registry[frozen.winner], after = next.registry[next.winner];
    if (!release) {
        assert.notDeepEqual(before, after, '未达标的配置不得原样重试');
        return;
    }
    assert.deepEqual(before, after, '达标后必须确认同一候选');
    for (const key of before.keys) assert.deepEqual(frozen.weights[key], next.weights[key]);
    if (frozen.wave === 'j') assert.deepEqual({...next, wave: 'j'}, frozen, '确认阶段必须保持代码和开放结果不变');
}


// 保持输入、偏好和样本顺序不变。对照只去掉候选能看到的邻段。
export function compare(rows, controls, model, winner, bytes) {
    const plain = {predict({neighbors, ...input}) { return model.predict(input); }};
    const predictions = {};
    const scores = map({...controls, plain, [winner]: model}, (runner, name) => {
        const {outcomes, total} = study(rows, runner, predictions.B0);
        const result = {...total, outcomes: hash(outcomes)};
        for (const [old, tag] of [['v1', 'vsV1'], ['v2', 'vsV2'], ['regional', 'vsC'], ['plain', 'vsPlain']]) {
            if (predictions[old]) result[tag] = paired(predictions[old], outcomes);
        }
        predictions[name] = outcomes;
        return result;
    });
    const coverage = [0, 0, 0];
    for (const {input} of rows) coverage[input.neighbors?.length ?? 0]++;
    if (coverage[0] === rows.length) assert.deepEqual(predictions.plain, predictions[winner]);
    const gate = t => gates(t, scores.B0, bytes, t.p99Us);
    return {digest: hash(JSON.stringify(rows)), coverage, scores, isolated: gate(scores.plain), ...gate(scores[winner])};
}

async function final(api, {wave, registry, winner, control}, freeze) {
    const {bytes} = registry[winner];
    const controls = {B0: baseline(api), v1: first(api, 'blend-2-0'), v2: second(api, 'han2'),
        regional: third(api, control)};
    const model = detector(registry[winner]);
    const reports = map(await blind(wave), rows => compare(rows, controls, model, winner, bytes));
    const release = primary.every(k => reports[k].release);
    const plainPass = primary.every(k => reports[k].isolated.release);
    return {wave, freeze, winner, bytes, node: process.version, release, plainPass, reports};
}

export async function run(mode, wave) {
    assert.ok(['select', 'verify', 'final'].includes(mode) && ['j', 'k'].includes(wave),
        '用法：experiment.mjs select|verify|final j|k');
    const path = file('freeze', wave), output = resolve(root, 'holdout-' + wave + '.json');
    const last = prior(wave);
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
    confirm(last, selected);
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
