// 训练过程只按外部频率和训练数据中的词频排序。不拿评测分区挑选词条。
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { hash } from '../language/v2/banks.mjs';
import { ROOT } from './validation.mjs';
import { priorities, priorityArg, samples } from './latin-training.mjs';
import { classes, latin } from './latin.mjs';
import { buckets, codes, header, key } from './lexicon.mjs';

async function vocabulary(boost = 0) {
    const counts = new Map(), totals = new Float64Array(classes);
    for await (const {k, tokens, file} of samples()) {
        const weight = file.includes('v1/') ? .2 : file.includes('v2/') ? 1.5 : 1;
        for (const token of tokens) {
            if (!counts.has(token)) counts.set(token, new Float64Array(classes));
            counts.get(token)[k] += weight;
            totals[k] += weight;
        }
    }
    const mean = totals.reduce((a, b) => a + b) / classes;
    const frequencies = latin.map(lang => {
        const table = new Map();
        const path = resolve(ROOT, 'open/freq-' + lang + '.tsv');
        for (const row of readFileSync(path, 'utf8').trimEnd().split('\n')) {
            const split = row.lastIndexOf('\t'), word = row.slice(0, split), cb = Number(row.slice(split + 1));
            table.set(word, cb);
            if (cb <= 630 && !counts.has(word)) counts.set(word, new Float64Array(classes));
        }
        return table;
    });
    const rows = [];
    for (const [token, raw] of counts) {
        const freq = frequencies.map(table => table.get(token) ?? 840);
        const min = Math.min(...freq);
        const count = raw.map((x, i) => x * mean / totals[i]);
        const sum = count.reduce((a, b) => a + b);
        const smooth = .14 + .001 * sum;
        // 联合通用词频和界面用语。频率档越低越常见，缺词惩罚封顶。
        const logits = count.map((x, j) => Math.log(x + smooth) + .85 * Math.max(-5, (min - freq[j]) / 45));
        const max = Math.max(...logits);
        const costs = logits.map(x => Math.min(255, (max - x) * 16));
        const prior = Math.log1p(sum) * .7 + Math.max(0, (800 - min) / 91);
        rows.push({hash: key(token), costs, prior: prior + boost * Math.log(1 + sum)});
    }
    return rows.sort((a, b) => b.prior - a.prior);
}

// 用固定顺序的 Lloyd 迭代把常见的六语相对代价压缩为 256 个代表向量。
function cluster(rows) {
    const centers = new Float64Array(codes * classes);
    for (let i = 0; i < codes; i++) centers.set(rows[Math.floor(i * rows.length / codes)].costs, i * classes);
    for (let pass = 0; pass < 6; pass++) {
        const sums = new Float64Array(centers.length), sizes = new Uint32Array(codes);
        for (const row of rows) {
            let best = Infinity;
            for (let i = 0; i < codes; i++) {
                let loss = 0;
                for (let k = 0; k < classes; k++) loss += (row.costs[k] - centers[i * classes + k]) ** 2;
                if (loss < best) {
                    best = loss;
                    row.code = i;
                }
            }
            sizes[row.code]++;
            for (let k = 0; k < classes; k++) sums[row.code * classes + k] += row.costs[k];
        }
        for (let i = 0; i < centers.length; i++) {
            const n = sizes[Math.floor(i / classes)];
            if (n) centers[i] = sums[i] / n;
        }
    }
    return Uint8Array.from(centers, Math.round);
}

export function pack(ranked, limit) {
    const unique = new Map();
    // 碰撞时保留先出现、训练支持更高的一条。
    for (const row of ranked) {
        if (!unique.has(row.hash)) unique.set(row.hash, row);
        if (unique.size === limit) break;
    }
    assert.equal(unique.size, limit);
    const rows = [...unique.values()];
    const data = Buffer.alloc(header + rows.length * 3);
    data.set(cluster(rows), (buckets + 1) * 2);
    rows.sort((a, b) => a.hash - b.hash);
    let i = 0;
    for (let bin = 0; bin <= buckets; bin++) {
        data.writeUInt16LE(i, bin * 2);
        while (i < rows.length && rows[i].hash >>> 16 === bin) {
            data.writeUInt16LE(rows[i].hash & 65535, header + 3 * i);
            data[header + 3 * i + 2] = rows[i].code;
            i++;
        }
    }
    return data;
}

if (import.meta.main) {
    const priority = priorityArg();
    const ranked = await vocabulary(priorities[priority]);
    const compact = priority || process.argv.includes('--compact');
    const bytes = pack(ranked, compact ? 33000 : 36000);
    const path = resolve(ROOT, priority ? priority + '.bin' : compact ? 'compact.bin' : 'lexicon.bin');
    if (process.argv.includes('--check')) assert.equal(hash(bytes), hash(readFileSync(path)));
    else writeFileSync(path, bytes);
    console.log(JSON.stringify({words: ranked.length, bytes: bytes.length, sha256: hash(bytes)}));
}
