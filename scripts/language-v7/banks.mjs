import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isolated } from '../language/holdout.mjs';
import { hash, mixedDom, primary } from '../language/v2/banks.mjs';
import { withDom } from '../language/v2/dom-fixture.mjs';
import { articles } from '../language-v4/articles.mjs';
import { supplemental } from '../language-v5/banks.mjs';
import open from './open.json' with {type: 'json'};
import splits from './splits.json' with {type: 'json'};

export const root = resolve(import.meta.dirname, '../../.agents/out/language-v7');

function attach(rows, index) {
    assert.equal(Object.keys(index).length, rows.length);
    return rows.map(row => {
        const [id] = row.origins;
        const neighbors = index[id];
        assert.equal(row.origins.length, 1);
        assert.ok(Array.isArray(neighbors) && neighbors.length <= 2 && neighbors.every(t => Array.from(t).length <= 224));
        return {...row, input: {...row.input, neighbors: Object.freeze(neighbors)}};
    });
}

export function development() {
    const {articles: wiki, projects: unknown} = supplemental();
    const sets = {known: articles('known'), other: articles('other'), wiki, unknown};
    return Object.fromEntries(Object.entries(sets).map(([name, rows]) => {
        const data = readFileSync(resolve(root, 'open', name + '.json'));
        assert.equal(hash(data), open[name].sha256);
        return [name, attach(rows, JSON.parse(data))];
    }));
}

function bank(wave, suite) {
    const spec = splits[wave + '/' + suite];
    const data = readFileSync(resolve(root, 'sealed', wave, suite + '.jsonl'));
    assert.equal(hash(data), spec.sha256);
    const rows = data.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, spec.size);
    return rows;
}

export async function blind(wave) {
    assert.ok(['j', 'k'].includes(wave));
    const start = wave === 'j' ? 5701 : 5801;
    const reports = {}, raw = {};
    for (const [i, name] of primary.slice(0, 4).entries()) {
        const rows = raw[name] = bank(wave, name);
        const tests = isolated(rows, name, start + i);
        reports[name] = i < 2 ? tests : attach(tests, Object.fromEntries(rows.map(r => [r.id, r.neighbors])));
    }
    return {...reports, ...await withDom(api => mixedDom(api, raw, start + 4))};
}
