import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isolated } from '../language/holdout.mjs';
import { hash, mixedDom, primary } from '../language/v2/banks.mjs';
import { withDom } from '../language/v2/dom-fixture.mjs';
import splits from './splits.json' with {type: 'json'};

export const root = resolve(import.meta.dirname, '../../.agents/out/language-v5');

function bank(wave, name) {
    const spec = splits[wave + '/' + name];
    const file = resolve(root, wave === 'open' ? 'open' : 'sealed/' + wave, name + '.jsonl');
    const data = readFileSync(file);
    assert.equal(hash(data), spec.sha256, '分区摘要不符 ' + name);
    const rows = data.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, spec.size);
    return rows;
}

export function supplemental() {
    return {
        articles: isolated(bank('open', 'wiki'), 'wiki', 6401),
        projects: isolated(bank('open', 'unknown'), 'unknown', 6402),
    };
}

// 偏好轮换限单段。混排中两个片段的同语、异语关系依赖原目标语。
export function pressureSets(open) {
    const {ui, prose, wiki, unknown} = open;
    return {ui, prose, wiki, unknown, ...supplemental()};
}

export async function blind(wave) {
    assert.ok(['f', 'g'].includes(wave));
    const start = wave === 'f' ? 5301 : 5401;
    const sets = {}, banks = {};
    for (const [i, name] of primary.slice(0, 4).entries()) {
        banks[name] = bank(wave, name);
        sets[name] = isolated(banks[name], name, start + i);
    }
    return {...sets, ...await withDom(api => mixedDom(api, banks, start + 4))};
}
