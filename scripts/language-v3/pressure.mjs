// 逐句轮换六个目标语，固定自动来源。诊断偏好风险，不改变正式评测分母或候选排名。
import assert from 'node:assert/strict';
import { example, LANGUAGES } from '../language/generator.mjs';
import { grade } from '../language/evaluate.mjs';
import { openCases } from '../language/v2/banks.mjs';
import { create } from './pipeline.mjs';
import { extended } from './validation.mjs';
import { variants } from './variants.mjs';

export function sweep(rows, model) {
    const misses = Object.fromEntries(LANGUAGES.map(l => [l, 0]));
    const redundant = {...misses};
    let translate = 0, target = 0;
    for (const {id, input: {text}, expected} of rows) {
        if (expected.length !== 1) throw new Error('只允许单段开放数据');
        for (const to of LANGUAGES) {
            const row = example(id, 'sweep', [{id, text, lang: expected[0].lang}], {to});
            const t = grade(row, model.predict(row.input));
            misses[to] += t.missed;
            redundant[to] += t.redundant;
            translate += t.translate;
            target += t.target;
        }
    }
    const sum = counts => Object.values(counts).reduce((a, b) => a + b);
    return {translate, target, missed: sum(misses), redundant: sum(redundant), byTarget: {misses, redundant}};
}

if (import.meta.main) {
    const sets = {ui: openCases('ui', 4701), wiki: openCases('wiki', 4703),
        unknown: openCases('unknown', 4704), extended: extended()};
    for (const name of process.argv.slice(2)) {
        assert.ok(Object.hasOwn(variants, name), '未知候选');
        const model = create(undefined, variants[name]);
        for (const [source, rows] of Object.entries(sets)) {
            console.log(JSON.stringify({name, source, ...sweep(rows, model)}));
        }
    }
}
