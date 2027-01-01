// 只读取已冻结的非拉丁权重和 wordfreq 的聚合统计。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { hash } from '../language/v2/banks.mjs';
import frozen from '../language-v3/freeze-c.json' with {type: 'json'};
import { documents } from '../language-v3/latin-training.mjs';
import { evidence, pack, pairId, tableSize } from './nonlatin.mjs';

function counts(language, sha, pairs) {
    const input = readFileSync('.agents/out/language-v3/open/freq-' + language + '.tsv');
    assert.equal(hash(input), sha);
    const weights = new Float64Array(tableSize * 4);
    let total = 0;
    for (const row of input.toString().trimEnd().split('\n')) {
        const [token, cb] = row.split('\t');
        if (/^[\u4e00-\u9fff]{2}$/u.test(token)) {
            const item = pairs.get(token) ?? {token, zh: 800, ja: 800, count: 0, balance: 0};
            item[language] = Number(cb);
            pairs.set(token, item);
        }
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

// 两种语言各保留 480 个词。字形已有方向、两种统计互相矛盾时不叠加。
async function phrases(pairs, glyphs, strength) {
    for await (const {lang, text} of documents(true)) {
        if (lang !== 'ja' && lang !== 'zh-Hans') continue;
        for (const [, term] of text.matchAll(/(?=([\u4e00-\u9fff]{2}))/gu)) {
            const item = pairs.get(term);
            if (item) {
                item.count++;
                item.balance += lang === 'ja' ? -1 : 1;
            }
        }
    }
    const priority = p => Math.min(p.zh, p.ja) - strength * Math.log1p(p.count);
    const entries = [1, -1].flatMap(sign => [...pairs.values()].filter(p =>
        (p.ja - p.zh) * sign >= 75 && p.balance * sign >= 0 && !evidence(p.token, glyphs))
        .sort((a, b) => priority(a) - priority(b)).slice(0, 480)
        .map(({token}) => 2 * pairId(token.charCodeAt(0), token.charCodeAt(1)) + Number(sign > 0)));
    const data = Buffer.alloc(entries.length * 4);
    entries.sort((a, b) => a - b).forEach((entry, i) => data.writeUInt32LE(entry, 4 * i));
    return data;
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
    const pairs = new Map();
    const zh = counts('zh', '579786508c385a40f137fe19fc76473a336f83bc94ca663140882f82ebde3361', pairs);
    const ja = counts('ja', 'cdca74cced6e3336eaca214d1692d7a004c6fab8464f806b60e4edb98f5b3ef1', pairs);
    const orthography = compare(zh, ja);
    const terms = await phrases(pairs, orthography, 80);
    for (const [key, data] of Object.entries({sparse: pack(old), orthography, terms})) {
        const path = '.agents/out/language-v4/' + key + '.bin';
        if (process.argv.includes('--check')) assert.equal(hash(readFileSync(path)), hash(data));
        else writeFileSync(path, data);
        console.log(key, data.length, hash(data));
    }
}
