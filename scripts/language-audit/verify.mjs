// 只用已归档的汇总和冻结记录重算每组门槛。不读取或重跑任何盲测原文。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const primary = ['ui', 'prose', 'wiki', 'unknown', 'dom'];
const sha = value => createHash('sha256').update(value).digest('hex');
const read = (dir, file) => readFileSync(resolve(import.meta.dirname, '../' + dir, file + '.json'));
const previous = {
    'freeze-a': 'fdda10c5e1554442a3ae001412de8bf90c46c3eff70f4c989132935b30b572d3',
    'result-a': '3cbd25fb058ddaf418841f67750c859a15d17434093dd2ff28348a6d796d863a',
};

function checkGroup(group, key, name, bytes, plain = false) {
    const {scores} = group, t = scores[name], b = scores.B0;
    const tests = plain ? group.isolated : group;
    const {cases, translate, target, excluded, missed, redundant, outside, routed, nnCalls, p99Us} = t;
    assert.ok(cases > 0 && translate > 0 && t.correct <= cases && p99Us >= 0);
    if (key === 'dom' || key === 'flat') assert.deepEqual([cases, translate, target, excluded], [4000, 4000, 4000, 0]);
    else assert.equal(translate + target + excluded, cases);
    for (const [n, cap] of [[missed, translate], [redundant, target], [outside, excluded], [routed, nnCalls]]) {
        assert.ok(Number.isSafeInteger(n) && n >= 0 && n <= cap);
    }
    for (const [control, tag] of [['B0'], ['v1', 'vsV1'], ['v2', 'vsV2'], ['regional', 'vsC'], ['plain', 'vsPlain']]) {
        if (control === name || (!scores[control] && ['regional', 'plain'].includes(control))) continue;
        const ref = scores[control], pair = tag ? t[tag] : t;
        for (const k of ['cases', 'translate', 'target', 'excluded']) assert.equal(t[k], ref[k]);
        assert.equal(t.correct - ref.correct, pair.fixed - pair.regressed);
    }
    const recall = missed * 200 < translate, same = target ? redundant * 100 < target : null;
    const scope = outside <= b.outside && redundant <= b.redundant;
    const budget = routed * 10 <= cases && p99Us < 1000 && bytes <= 262144;
    const release = recall && same !== false && scope && budget;
    for (const [k, value] of Object.entries({recall, same, scope, budget, release})) assert.equal(tests[k], value);
    return release;
}

export function audit(result, freeze) {
    const {wave, winner, bytes, reports, passages} = result;
    assert.equal(wave, freeze.wave);
    assert.equal(winner, freeze.winner);
    assert.equal(freeze.regression, 320);
    const option = (freeze.registry ?? freeze.candidates)[winner];
    assert.equal(option.bytes, bytes);
    assert.equal(option.keys.reduce((n, k) => n + freeze.weights[k].bytes, 0), bytes);
    const failures = [], isolated = [], review = [];
    const context = 'plainPass' in result;
    for (const k of [...primary, 'flat']) {
        const group = reports[k];
        if (!checkGroup(group, k, winner, bytes) && k !== 'flat') failures.push(k);
        if (context) {
            assert.equal(group.coverage.reduce((a, b) => a + b), group.scores[winner].cases);
            if (!group.coverage[1] && !group.coverage[2]) {
                assert.equal(group.scores[winner].outcomes, group.scores.plain.outcomes);
            }
            if (!checkGroup(group, k, 'plain', bytes, true) && k !== 'flat') isolated.push(k);
        }
        if (passages) {
            const view = ['ui', 'prose'].includes(k) ? group : passages[k];
            assert.equal(view?.scores[winner].cases, group.scores[winner].cases);
            if (!checkGroup(view, k, winner, bytes) && k !== 'flat') review.push(k);
        }
    }
    if (context) assert.equal(result.plainPass, !isolated.length);
    if (passages) {
        assert.equal(result.projectPass, !failures.length);
        assert.equal(result.passagePass, !review.length);
    }
    assert.equal(result.release, !failures.length && !review.length);
    return {wave, winner, failures, ...(passages && {review}), ...(context && {isolated}), release: result.release};
}

export function verify(pairs) {
    let history = previous, prior;
    const used = new Set();
    for (const [name, digest] of Object.entries(previous)) assert.equal(sha(read('language/v2', name)), digest);
    for (const [index, pair] of pairs.entries()) {
        const dir = 'language-v' + (index + 3), current = {};
        for (const wave of pair) {
            const raw = read(dir, 'freeze-' + wave), data = read(dir, 'result-' + wave);
            const freeze = JSON.parse(raw), result = JSON.parse(data);
            assert.equal(result.wave, wave);
            assert.equal(result.freeze, sha(raw));
            assert.deepEqual(freeze.history ?? freeze.historical, history);
            current['freeze-' + wave] = result.freeze;
            current['result-' + wave] = sha(data);
            for (const key of primary) {
                const digest = result.reports[key].digest;
                assert.match(digest, /^[a-f0-9]{64}$/);
                assert.ok(!used.has(digest), '重复输入 ' + wave + '/' + key);
                used.add(digest);
            }
            const status = audit(result, freeze);
            if (prior?.status.release) {
                assert.deepEqual({...freeze, wave: prior.status.wave}, prior.freeze);
                status.confirmed = status.release;
            }
            console.log(JSON.stringify(status));
            prior = {status, freeze};
        }
        history = current;
    }
}

if (import.meta.main) verify(['bc', 'de', 'fg', 'hi']);
