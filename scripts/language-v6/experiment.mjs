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
import { committed, score } from '../language-v4/experiment.mjs';
import { open } from '../language-v4/banks.mjs';
import { manifest as previous } from '../language-v5/experiment.mjs';
import { pressureSets } from '../language-v5/banks.mjs';
import { blind, root } from './banks.mjs';
import { finalists as candidates, create, resources } from './pipeline.mjs';
import { rank, select } from '../language-v5/rank.mjs';

const dir = 'scripts/language-v6/';
const file = (kind, wave) => dir + kind + '-' + wave + '.json';
const encode = obj => JSON.stringify(obj, null, 2) + '\n';
const map = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]));
const fields = ['correct', 'missed', 'redundant', 'outside', 'routed', 'nnCalls', 'outcomes'];
const history = {
    'freeze-f': 'b1c72de1ee97ae65668a70856584999019d2b36ba8375ddda9795d76a30b900e',
    'freeze-g': 'c3d48289d0a88c5a4c53d961326b7baaacca991c68369e8771e2a9a7f80cdcc4',
    'result-f': 'aa07e5b482e2c6affcf80b3916a4ef6d6bf68e574bcf9587aa4eb3df7f07257b',
    'result-g': '5abc611af9a4332c5490f5de2dd73977cbdf14be94e3a9aa23a342a4a8398564',
};

export function manifest() {
    const old = map(history, (sha, key) => {
        const data = committed('scripts/language-v5/' + key + '.json');
        assert.equal(hash(data), sha);
        return JSON.parse(data);
    });
    const frozen = old['freeze-g'];
    for (const [k, value] of Object.entries(previous())) assert.deepEqual(value, frozen[k]);
    const paths = readdirSync(dir, {recursive: true}).filter(name =>
        /\.(mjs|py|json|txt)$/.test(name) && !/^(freeze|result)-[hi]\.json$/.test(name)).sort();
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
    const prev = wave === 'h' ? 'g' : 'h';
    const path = kind => prev === 'g' ? 'scripts/language-v5/' + kind + '-g.json' : file(kind, prev);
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
    if (frozen.wave === 'h') assert.deepEqual({...next, wave: 'h'}, frozen, '确认阶段必须保持代码和开放结果不变');
}

async function final(api, {wave, registry, winner, control}, freeze) {
    const {bytes} = registry[winner];
    const models = {B0: baseline(api), v1: first(api, 'blend-2-0'), v2: second(api, 'han2'),
        regional: third(api, control), [winner]: detector(registry[winner])};
    const sets = await blind(wave);
    const evaluate = rows => {
        const scores = score(rows, models);
        const t = scores[winner];
        return {digest: hash(JSON.stringify(rows)), scores, ...gates(t, scores.B0, bytes, t.p99Us)};
    };
    const reports = map(sets.reports, evaluate);
    const passages = map(sets.passages, evaluate);
    return {wave, freeze, winner, bytes, node: process.version, ...verdict(reports, passages), reports, passages};
}

// 两种口径共享界面和平行正文。单独验收两个百科组及各自的混排。
export function verdict(reports, passages) {
    const projectPass = primary.every(k => reports[k].release);
    const passagePass = primary.every(k => (['ui', 'prose'].includes(k) ? reports[k] : passages[k]).release);
    return {projectPass, passagePass, release: projectPass && passagePass};
}

export async function run(mode, wave) {
    assert.ok(['select', 'verify', 'final'].includes(mode) && ['h', 'i'].includes(wave),
        '用法：experiment.mjs select|verify|final h|i');
    const path = file('freeze', wave), output = resolve(root, 'holdout-' + wave + '.json');
    const last = prior(wave);
    const labels = JSON.parse(committed(dir + 'judgments.json'));
    for (const side of ['a', 'b']) {
        assert.equal(hash(committed(dir + 'labels-' + side + '.txt')), labels[side].sha256, '判读文件不符');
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
