// 初筛只复算能改变决策的目标语。正式选型另做全量计时和六目标偏好轮换。
import assert from 'node:assert/strict';
import { example, LANGUAGES } from '../language/generator.mjs';
import { grade } from '../language/evaluate.mjs';
import { extended } from '../language-v3/validation.mjs';
import { articles } from '../language-v4/articles.mjs';
import { open } from '../language-v4/banks.mjs';
import { supplemental } from '../language-v5/banks.mjs';
import { candidates, create, resources } from './pipeline.mjs';

function paired(rows, targets, auto, models) {
    const deltas = models.map(() => ({missed: 0, redundant: 0, outside: 0, fixed: 0, regressed: 0}));
    for (const row of rows) {
        const {text, to, hints, sources} = row.input;
        if (text.length < 60) continue;
        if (!auto && (!targets.includes(to) || hints.length || sources.length)) continue;
        const cases = auto ? targets.map(to => example(row.id, 'check',
            [{id: row.id, text, lang: row.expected[0].lang}], {to})) : [row];
        for (const sample of cases) {
            const scores = models.map(m => grade(sample, m.predict(sample.input)));
            const base = scores[0];
            for (const [i, t] of scores.entries()) {
                for (const field of ['missed', 'redundant', 'outside']) deltas[i][field] += t[field] - base[field];
                deltas[i].fixed += Number(t.correct > base.correct);
                deltas[i].regressed += Number(t.correct < base.correct);
            }
        }
    }
    return deltas;
}

if (import.meta.main) {
    const [, , list, ...names] = process.argv;
    const targets = list.split(',');
    assert.ok(names.length >= 2 && targets.every(to => LANGUAGES.includes(to)));
    const models = names.map(name => {
        assert.ok(Object.hasOwn(candidates, name));
        return create(resources(candidates[name]), candidates[name]);
    });
    const sets = {...await open(), ...supplemental(), known: articles('known'), other: articles('other'), extended: extended()};
    for (const [key, rows] of Object.entries(sets)) {
        for (const auto of [false, true]) {
            if (auto && ['dom', 'flat', 'legacy'].includes(key)) continue;
            const deltas = paired(rows, targets, auto, models);
            for (const [i, change] of deltas.entries()) {
                if (Object.values(change).some(Boolean)) console.log(JSON.stringify({
                    key, auto, base: names[0], name: names[i], ...change,
                }));
            }
        }
    }
}
