// 快速消融只比较受影响的开放条目。正式选型仍对全量开放集计分。
import assert from 'node:assert/strict';
import { grade } from '../language/evaluate.mjs';
import { example, LANGUAGES } from '../language/generator.mjs';
import { development } from './banks.mjs';
import { candidates, create, resources } from './pipeline.mjs';
import { contextual, entry, names, reader } from './context.mjs';

function comparisons(rows, auto, modes) {
    const options = candidates.editions;
    const weights = resources(options), model = create(weights, options);
    const read = reader(weights, options);
    const scores = Object.fromEntries(modes.map(k => [k, {missed: 0, redundant: 0, outside: 0, fixed: 0, lost: 0}]));
    for (const row of rows) {
        const {text, neighbors} = row.input;
        if (!neighbors.length || (!entry(text) && !names(text))) continue;
        const cases = auto ? LANGUAGES.map(to => example(row.id, 'check',
            [{id: row.id, text, lang: row.expected[0].lang}], {to})) : [row];
        for (const sample of cases) {
            const prediction = model.predict(sample.input);
            const primary = grade(sample, prediction);
            for (const mode of modes) {
                const updated = contextual({...sample.input, neighbors}, prediction, read, mode);
                if (updated === prediction) continue;
                const delta = scores[mode], next = grade(sample, updated);
                for (const field of ['missed', 'redundant', 'outside']) delta[field] += next[field] - primary[field];
                delta.fixed += Number(next.correct > primary.correct);
                delta.lost += Number(next.correct < primary.correct);
            }
        }
    }
    return scores;
}

if (import.meta.main) {
    const modes = process.argv.slice(2);
    assert.ok(modes.length && modes.every(k => candidates[k]?.contextMode === k));
    for (const [name, rows] of Object.entries(development())) {
        for (const auto of [false, true]) console.log(JSON.stringify({name, auto, scores: comparisons(rows, auto, modes)}));
    }
}
