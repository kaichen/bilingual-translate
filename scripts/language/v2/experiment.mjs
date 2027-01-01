// 先固定开发集选择。只有 final 在冻结文件已提交并且重放一致后读取指定盲测。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBaseline } from '../check-baseline.mjs';
import { baseline, development, evaluate, production } from '../evaluate.mjs';
import { create as previous } from '../decision.mjs';
import { paired } from '../experiment.mjs';
import { ROOT, hash, primary, suites } from './banks.mjs';
import { create } from './pipeline.mjs';

const trials = ['han2', 'han3', 'han35', 'adapt5', 'hybrid', 'safe7', 'safe8', 'nn'];
const bases = ['B0', 'v1'];
const scoreFields = ['correct', 'missed', 'redundant', 'outside', 'routed', 'nnCalls', 'outcomes'];

export const recallPass = row => row.translate > 0 && row.missed * 200 < row.translate;
export const withinBaseline = (row, b0) => row.redundant <= b0.redundant && row.outside <= b0.outside;

export function choose(scores, sizes) {
    const candidates = Object.keys(sizes).map(name => {
        const rows = primary.map(k => scores[k][name]);
        return {
            name, valid: rows.every((row, i) => recallPass(row) && withinBaseline(row, scores[primary[i]].B0)),
            macro: rows.reduce((s, t) => s + t.correct / t.cases, 0) / rows.length,
            missed: rows.reduce((s, t) => s + t.missed, 0), calls: rows.reduce((s, t) => s + t.nnCalls, 0),
        };
    }).filter(r => r.valid);
    if (!candidates.length) throw new Error('没有满足分来源门槛的候选');
    candidates.sort((a, b) => b.macro - a.macro || a.missed - b.missed || a.calls - b.calls || sizes[a.name] - sizes[b.name]);
    return candidates[0].name;
}

function manifest() {
    // 计算工作树实际字节。排除结果和说明文档，避免冻结记录对自身求摘要。
    const files = ['package.json', 'pnpm-lock.yaml'];
    for (const dir of ['entrypoints', 'scripts/language']) {
        for (const file of readdirSync(dir, {recursive: true})) {
            if (/\.(?:tsx?|mjs|py|json)$/.test(file) && !/^v2\/(?:freeze|result)-/.test(file)) files.push(dir + '/' + file);
        }
    }
    const sources = hash(JSON.stringify(files.sort().map(file => [file, hash(readFileSync(file))])));
    const weights = {};
    for (const name of ['domain', 'vocabulary', 'wide-linear', 'tiny']) {
        const folder = ['wide-linear', 'tiny'].includes(name) ? '../language-v1' : '.';
        const bytes = readFileSync(resolve(ROOT, folder, name + '.bin'));
        weights[name] = {bytes: bytes.length, sha256: hash(bytes)};
    }
    return {sources, weights};
}

function model(api, name) {
    if (name === 'B0') return baseline(api);
    if (name === 'v1') return previous(api, 'blend-2-0');
    return create(api, name);
}

function score(api, rows, names) {
    const scores = {}, outcomes = {};
    for (const name of names) {
        const runner = model(api, name);
        const result = evaluate(rows, runner, outcomes.B0);
        outcomes[name] = result.outcomes;
        const {total, latencyUs} = result.report;
        scores[name] = {...total, latencyUs, outcomes: hash(result.outcomes)};
        if (!bases.includes(name)) scores[name].vsV1 = paired(outcomes.v1, result.outcomes);
    }
    return scores;
}

async function select(api, wave, current) {
    const {domain, vocabulary, tiny} = current.weights;
    const sizes = Object.fromEntries(trials.map(n => [n,
        domain.bytes + vocabulary.bytes + (n === 'hybrid' || n === 'nn' ? tiny.bytes : 0)]));
    const open = await suites(), scores = {}, inputs = {}, counts = {};
    // 额外回放 v1 的固定用例和开发集。flat 仅诊断，均不计入跨来源平均。
    open.legacy = development();
    for (const [name, rows] of Object.entries(open)) {
        scores[name] = score(api, rows, [...bases, ...trials]);
        const {cases, translate, target, excluded} = scores[name].B0;
        inputs[name] = {cases, translate, target, excluded, digest: hash(JSON.stringify(rows))};
        counts[name] = Object.fromEntries(Object.entries(scores[name]).map(([key, row]) =>
            [key, scoreFields.map(field => row[field])]));
    }
    const winner = choose(scores, sizes);
    return {wave, ...current, winner, sizes, inputs, scoreFields, counts};
}

async function final(api, selection, freeze) {
    const {wave, winner, sizes} = selection;
    const reports = {};
    for (const [key, rows] of Object.entries(await suites(wave))) {
        const scores = score(api, rows, [...bases, winner]);
        const t = scores[winner];
        reports[key] = {
            digest: hash(JSON.stringify(rows)), scores, recall: recallPass(t), guard: withinBaseline(t, scores.B0),
            release: recallPass(t) && withinBaseline(t, scores.B0) && (!t.target || t.redundant * 100 < t.target) &&
                t.routed * 10 <= t.cases && sizes[winner] <= 256 * 1024 && t.latencyUs.p99 < 1000,
        };
    }
    const all = field => primary.every(key => reports[key][field]);
    return {wave, winner, freeze, node: process.version, bytes: sizes[winner], recall: all('recall'),
        guard: all('guard'), release: all('release'), reports};
}

async function run(mode, wave) {
    if (!['select', 'verify', 'final'].includes(mode) || !['a', 'b', 'c'].includes(wave)) {
        throw new Error('用法：experiment.mjs select|verify|final a|b|c');
    }
    const path = 'scripts/language/v2/freeze-' + wave + '.json';
    const output = resolve(ROOT, 'holdout-' + wave + '.json');
    const current = manifest();
    const frozen = mode === 'select' ? undefined : readFileSync(path);
    if (!frozen) assert.ok(!existsSync(path), '冻结记录已存在');
    if (mode === 'final') {
        assert.ok(!existsSync(output), '该批次已有本地结果');
        assert.deepEqual(execFileSync('git', ['show', 'HEAD:' + path]), frozen, '必须先提交冻结记录');
    }
    if (frozen) {
        const saved = JSON.parse(frozen);
        assert.equal(saved.sources, current.sources, '源码与冻结记录不符');
        assert.deepEqual(saved.weights, current.weights, '权重与冻结记录不符');
    }
    await checkBaseline();
    const api = await production('utils/common.ts');
    const selected = await select(api, wave, current);
    if (!frozen) writeFileSync(path, JSON.stringify(selected, null, 2) + '\n', {flag:'wx'});
    else assert.deepEqual(selected, JSON.parse(frozen), '开发集重放不符');
    if (mode !== 'final') return {mode, wave, winner:selected.winner, bytes:selected.sizes[selected.winner]};
    const result = await final(api, selected, hash(frozen));
    writeFileSync(output, JSON.stringify(result, null, 2) + '\n', {flag:'wx'});
    const {reports, ...summary} = result;
    return {...summary, output};
}

if (import.meta.main) console.log(await run(...process.argv.slice(2)));
