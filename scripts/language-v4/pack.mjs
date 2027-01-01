// 只读取已冻结的非拉丁权重和 wordfreq 的聚合统计。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { hash } from '../language/v2/banks.mjs';
import frozen from '../language-v3/freeze-c.json' with {type: 'json'};
import { pack, tableSize } from './nonlatin.mjs';

function counts(language, sha) {
    const input = readFileSync('.agents/out/language-v3/open/freq-' + language + '.tsv');
    assert.equal(hash(input), sha);
    const weights = new Float64Array(tableSize * 4);
    let total = 0;
    for (const row of input.toString().trimEnd().split('\n')) {
        const [token, cb] = row.split('\t');
        const weight = 10 ** ((600 - Number(cb)) / 200);
        for (const ch of token) {
            const i = ch.codePointAt(0) - 0x4e00;
            if (i >= 0 && i < weights.length) {
                weights[i] += weight;
                total += weight;
            }
        }
    }
    return {weights, total};
}

export function compare(zh, ja) {
    const table = new Uint8Array(tableSize);
    for (let i = 0; i < zh.weights.length; i++) {
        const ratio = ((zh.weights[i] + .03) / zh.total) / ((ja.weights[i] + .03) / ja.total);
        const tag = ratio > Math.exp(2) ? 1 : ratio < Math.exp(-2) ? 2 : 0;
        table[i >>> 2] |= tag << (2 * (i & 3));
    }
    return table;
}

if (import.meta.main) {
    const old = readFileSync('.agents/out/language-v3/search/nonlatin-fused.bin');
    assert.equal(hash(old), frozen.weights.nonLatin.sha256);
    const zh = counts('zh', '579786508c385a40f137fe19fc76473a336f83bc94ca663140882f82ebde3361');
    const ja = counts('ja', 'cdca74cced6e3336eaca214d1692d7a004c6fab8464f806b60e4edb98f5b3ef1');
    for (const [key, data] of Object.entries({sparse: pack(old), orthography: compare(zh, ja)})) {
        const path = '.agents/out/language-v4/' + key + '.bin';
        if (process.argv.includes('--check')) assert.equal(hash(readFileSync(path)), hash(data));
        else writeFileSync(path, data);
        console.log(key, data.length, hash(data));
    }
}
