import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isolated } from '../language/holdout.mjs';
import { development } from '../language/evaluate.mjs';
import { hash, mixedDom, primary, suites } from '../language/v2/banks.mjs';
import { withDom } from '../language/v2/dom-fixture.mjs';
import { cut, editor, office, players } from '../language-v3/validation.mjs';
import splits from './splits.json' with {type: 'json'};

export const root = resolve(import.meta.dirname, '../../.agents/out/language-v4');
export const interfaces = ['ui', 'players', 'cut', 'editor', 'office', 'dark'];

function bank(wave, name) {
    const spec = splits[wave + '/' + name];
    const input = readFileSync(resolve(root, wave === 'open' ? 'open' : 'sealed/' + wave, name + '.jsonl'));
    assert.equal(hash(input), spec.sha256, '输入分区摘要不符');
    const rows = input.toString().trimEnd().split('\n').map(s => JSON.parse(s));
    assert.equal(rows.length, spec.size);
    return rows;
}

export function dark(seed = 6206) {
    return isolated(bank('open', 'ui'), 'darktable', seed);
}

export async function open() {
    return {...await suites(), legacy: development(), players: players(), cut: cut(),
        editor: editor(), office: office(), dark: dark()};
}

// 只从一次性 final 入口调用，完整沿用原生成器。
export async function blind(wave) {
    assert.ok(['d', 'e'].includes(wave));
    const start = wave === 'd' ? 5101 : 5201;
    const sets = {}, banks = {};
    for (const [i, name] of primary.slice(0, 4).entries()) {
        banks[name] = bank(wave, name);
        sets[name] = isolated(banks[name], name, start + i);
    }
    return {...sets, ...await withDom(api => mixedDom(api, banks, start + 4))};
}
