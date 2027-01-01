import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isolated } from '../language/holdout.mjs';
import { hash, mixedDom, primary } from '../language/v2/banks.mjs';
import { withDom } from '../language/v2/dom-fixture.mjs';
import articles from './articles.json' with {type: 'json'};
import samples from './samples.json' with {type: 'json'};

export const root = resolve(import.meta.dirname, '../../.agents/out/language-v6');

function bank(part, passages) {
    const spec = passages ? passages[part] : articles[part] ?? samples[part];
    const path = resolve(root, 'sealed', passages ? 'passages' : '', part + '.jsonl');
    const data = readFileSync(path);
    assert.equal(hash(data), spec.sha256, '分区摘要不符 ' + part);
    const rows = data.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, spec.size);
    return rows;
}

export function aligned(original, revised) {
    assert.equal(original.length, revised.length);
    for (const [i, row] of original.entries()) {
        const {lang, ...a} = row, {lang: next, ...b} = revised[i];
        assert.deepEqual(a, b, '段落、编号、分组或顺序变化');
        assert.ok(lang && next);
    }
}

export async function blind(wave) {
    assert.ok(['h', 'i'].includes(wave));
    const labels = JSON.parse(readFileSync(resolve(import.meta.dirname, 'judgments.json')));
    const start = wave === 'h' ? 5501 : 5601;
    const reports = {}, passages = {}, original = {}, revised = {};
    for (const [i, name] of primary.slice(0, 4).entries()) {
        const part = wave + '/' + name;
        original[name] = bank(part);
        reports[name] = isolated(original[name], name, start + i);
        if (i < 2) {
            revised[name] = original[name];
            continue;
        }
        revised[name] = bank(part, labels);
        aligned(original[name], revised[name]);
        passages[name] = isolated(revised[name], name, start + i);
    }
    await withDom(api => {
        Object.assign(reports, mixedDom(api, original, start + 4));
        Object.assign(passages, mixedDom(api, revised, start + 4));
    });
    return {reports, passages};
}
