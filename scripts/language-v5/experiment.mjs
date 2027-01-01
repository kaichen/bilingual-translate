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
import { size } from '../language-v3/compare.mjs';
import { reserve } from '../language-v3/experiment.mjs';
import { create as third } from '../language-v3/pipeline.mjs';
import { sweep } from '../language-v3/pressure.mjs';
import { manifest as previous, committed, score } from '../language-v4/experiment.mjs';
import { open } from '../language-v4/banks.mjs';
import { pressureSets, blind, root } from './banks.mjs';
import { candidates, create, resources } from './pipeline.mjs';
import { rank, select } from './rank.mjs';

const dir = 'scripts/language-v5/';
const file = (kind, wave) => dir + kind + '-' + wave + '.json';
const encode = obj => JSON.stringify(obj, null, 2) + '\n';
const map = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]));
const fields = ['correct', 'missed', 'redundant', 'outside', 'routed', 'nnCalls', 'outcomes'];
const history = {
    'freeze-d': 'a121cef12ebface272c0d38c8e2556ff16c3b9279b7bacaa79483154dc005a27',
    'freeze-e': '83d61949a7fb3e8cbb014d1c1216a5c0301a1d6fd28c13f2f659488f0db10837',
    'result-d': '463634c78743a746442566c41e9ee3ee50fdec8a74b85fd3de1dc91b52e74087',
    'result-e': 'f5433d3f52fd84576bc32582f18d1934d29ae91491a6522ab92b5643e5e08e0f',
};

export function manifest() {
    const old = map(history, (sha, key) => {
        const data = committed('scripts/language-v4/' + key + '.json');
        assert.equal(hash(data), sha);
        return JSON.parse(data);
    });
    const frozen = old['freeze-e'];
    for (const [k, value] of Object.entries(previous())) assert.deepEqual(value, frozen[k]);
    const paths = readdirSync(dir, {recursive: true}).filter(name =>
        /\.(mjs|py|json)$/.test(name) && !/^(freeze|result)-[fg]\.json$/.test(name)).sort();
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
    const sets = await open();
    const inputs = map(sets, (rows, key) => {
        const scores = reports[key] = score(rows, {...controls, ...models});
        const {cases, translate, target, excluded} = scores.B0;
        return {cases, translate, target, excluded, digest: hash(JSON.stringify(rows)),
            counts: map(scores, row => fields.map(k => row[k]))};
    });
    const stress = pressureSets(sets);
    const rotations = map(models, model => map(stress, rows => sweep(rows, model)));
    const base = map(reports, group => group.B0);
    const ranks = map(snapshot.registry, ({bytes}, name) =>
        rank(map(reports, group => group[name]), base, rotations[name], bytes, name));
    const winner = select(ranks);
    const regression = reports.legacy[winner].regression;
    return {wave, ...snapshot, winner, ranks, regression, fields, inputs, rotations};
}

function prior(wave) {
    const prev = wave === 'f' ? 'e' : 'f';
    const path = kind => prev === 'e' ? 'scripts/language-v4/' + kind + '-e.json' : file(kind, prev);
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
    if (frozen.wave === 'f') assert.deepEqual({...next, wave: 'f'}, frozen, '确认阶段必须保持代码和开放结果不变');
}

async function final(api, {wave, registry, winner, control}, freeze) {
    const {bytes} = registry[winner];
    const models = {B0: baseline(api), v1: first(api, 'blend-2-0'), v2: second(api, 'han2'),
        regional: third(api, control), [winner]: detector(registry[winner])};
    const reports = map(await blind(wave), rows => {
        const scores = score(rows, models);
        const t = scores[winner];
        return {digest: hash(JSON.stringify(rows)), scores, ...gates(t, scores.B0, bytes, t.p99Us)};
    });
    const release = primary.every(name => reports[name].release);
    return {wave, freeze, winner, bytes, node: process.version, release, reports};
}

export async function run(mode, wave) {
    assert.ok(['select', 'verify', 'final'].includes(mode) && ['f', 'g'].includes(wave),
        '用法：experiment.mjs select|verify|final f|g');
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
