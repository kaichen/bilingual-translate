// 仅对固定的开放文章分层抽查。标签不回流至拟合、选型、盲测或原始计数。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { grade } from '../language/evaluate.mjs';
import { LANGUAGES } from '../language/generator.mjs';
import { hash } from '../language/v2/banks.mjs';
import { letters } from '../language-v3/evidence.mjs';
import { candidates, create, resources } from '../language-v4/pipeline.mjs';
import { root, supplemental } from '../language-v5/banks.mjs';

const config = candidates.imprints;
const model = create(resources(config), config);
const {articles, projects} = supplemental();
const pool = [];
function sorted(rows, tag) {
    const keyed = rows.map(row => [hash(tag + row.text), row]);
    keyed.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return keyed.map(([, row]) => row);
}

function sample(rows, size, known) {
    const errors = [], controls = new Map();
    for (const row of rows) {
        const {text} = row.input;
        const {lang, action} = row.expected[0];
        if (letters(text) < 60 || !(known ? LANGUAGES.includes(lang) : action === 'translate')) continue;
        const input = known ? {...row.input, to: lang, sources: []} : row.input;
        const predicted = model.predict(input);
        const error = known ? predicted.ranges.some(([a, b]) => letters(text.slice(a, b))) :
            Boolean(grade(row, predicted).missed);
        const entry = {text, lang, to: input.to, known, error};
        if (error) errors.push(entry);
        else {
            if (!controls.has(lang)) controls.set(lang, []);
            controls.get(lang).push(entry);
        }
    }
    assert.equal(errors.length, known ? 147 : 96);
    for (const [lang, group] of controls) controls.set(lang, sorted(group, 'independent-control-'));
    for (const row of sorted(errors, 'independent-audit-').slice(0, size)) {
        const control = controls.get(row.lang).pop();
        assert.ok(control);
        pool.push(row, control);
    }
}

sample(articles, 60, true);
sample(projects, 40, false);
const rows = sorted(pool, 'masked-audit-');
const masked = rows.map(({text}, i) => (i + 1) + '\t' + text.replaceAll('\n', ' ') + '\n').join('');
assert.equal(hash(masked), 'c5ee04d09b93ed5778d6fa1406a42f3d1e173e18e1ce70f9716e805a334fbeda');
if (process.argv.includes('--export')) writeFileSync(resolve(root, 'audit-masked.txt'), masked, {flag: 'wx'});

const labels = readFileSync(resolve(import.meta.dirname, 'labels.txt'), 'utf8').trim().split(/\s+/);
assert.equal(labels.length, rows.length);
const codes = [...LANGUAGES, 'uk', 'de', 'es', 'pt', 'it'];
const counts = {};
for (const [i, {known, error, lang, to}] of rows.entries()) {
    const code = labels[i];
    assert.ok([...codes, 'other', 'mixed', 'unclear'].includes(code));
    const group = (known ? 'known' : 'unseen') + (error ? 'Error' : 'Control');
    const bucket = counts[group] ??= {};
    const outcome = ['mixed', 'unclear'].includes(code) ? code : known ?
        (code === lang ? 'project' : 'different') : code === to ? 'target' :
        codes.includes(code) ? 'known' : 'other';
    bucket[outcome] = (bucket[outcome] ?? 0) + 1;
}
console.log(counts);
