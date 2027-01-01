// 目标语轮换沿用相同的自动原文分母，保留真实可用的邻段。
import assert from 'node:assert/strict';
import { LANGUAGES, example } from '../language/generator.mjs';
import { grade } from '../language/evaluate.mjs';
import { gates } from '../language-v3/gates.mjs';
import { measure } from '../language-v4/rank.mjs';
import { pressure } from '../language-v5/rank.mjs';

export const names = ['known', 'other', 'articles', 'projects'];
export { select } from '../language-v5/rank.mjs';

export function rotate(rows, model) {
    const misses = Object.fromEntries(LANGUAGES.map(l => [l, 0]));
    const redundant = {...misses};
    let translate = 0, target = 0;
    for (const {id, input: {text, neighbors}, expected} of rows) {
        assert.equal(expected.length, 1);
        for (const to of LANGUAGES) {
            const row = example(id, 'sweep', [{id, text, lang: expected[0].lang}], {to});
            const result = grade(row, model.predict({...row.input, neighbors}));
            misses[to] += result.missed;
            redundant[to] += result.redundant;
            translate += result.translate;
            target += result.target;
        }
    }
    const sum = counts => Object.values(counts).reduce((a, b) => a + b, 0);
    return {translate, target, missed: sum(misses), redundant: sum(redundant), byTarget: {misses, redundant}};
}

export function rank(rows, base, rotations, bytes, name) {
    const trial = measure(rows, base, bytes, name);
    const rates = [];
    for (const key of names) {
        const row = rows[key], reference = base[key];
        for (const field of ['cases', 'translate', 'target', 'excluded']) assert.equal(row[field], reference[field]);
        assert.ok(row.p99Us >= 0 && row.p99Us < 1000, '上下文推断耗时超限 ' + key + '/' + name);
        const g = gates(row, reference, bytes, row.p99Us);
        trial.qualified &&= g.scope && g.budget;
        trial.failed += Number(!g.release);
        const fixed = pressure(row), auto = pressure(rotations[key]);
        trial.worst = Math.max(trial.worst, fixed.risk, auto.risk);
        rates.push(row.correct / row.cases, auto.accuracy);
    }
    return {...trial, accuracy: rates.reduce((a, b) => a + b, 0) / rates.length};
}
