// 两个字符级 logistic 识别器，训练数据仅为三个开放训练集。
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { features, SIZE } from './chargram.mjs';
const labels = new Map([['zh-Hans', 0], ['ja', 1], ['ru', 2], ['uk', 3]]);
const rows = [], counts = new Uint32Array(4);
const paths = ['.agents/out/language-v1/open/train.jsonl', '.agents/out/language-v2/open/train.jsonl', '.agents/out/language-v3/open/kde.jsonl'];
if (process.argv.includes('--media'))
    paths.push('.agents/out/language-v3/open/media.jsonl');
for (const path of paths) {
    for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
        const row = JSON.parse(line), k = labels.get(row.lang);
        if (k === undefined)
            continue;
        const f = features(row.text, k < 2 ? 'han' : 'cyr');
        if (!f.length)
            continue;
        rows.push({ k, ids: Uint16Array.from(f) });
        counts[k]++;
    }
}
const weights = [new Float32Array(SIZE), new Float32Array(SIZE)], bias = new Float32Array(2);
let state = 701;
function next() { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 4294967296; }
const order = Uint32Array.from({ length: rows.length }, (_, i) => i);
for (const [epoch, rate] of [0.08, 0.04, 0.025].entries()) {
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1)), tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
    }
    for (const idx of order) {
        const { k, ids } = rows[idx], pair = k >> 1, target = Number(k % 2 === 0), scale = 1 / Math.sqrt(ids.length);
        const sampleWeight = (counts[pair * 2] + counts[pair * 2 + 1]) / (2 * counts[k]);
        let logit = bias[pair];
        const w = weights[pair];
        for (const id of ids)
            logit += w[id] * scale;
        const gradient = rate * sampleWeight * (target - 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, logit)))));
        for (const id of ids)
            w[id] += gradient * scale;
        bias[pair] += gradient * 0.2;
    }
    console.log(JSON.stringify({ epoch: epoch + 1, examples: rows.length }));
}
const bytes = Buffer.alloc(SIZE * 2 + 16), scales = new Float32Array(2);
for (let pair = 0; pair < 2; pair++) {
    let max = 0;
    for (const value of weights[pair])
        max = Math.max(max, Math.abs(value));
    scales[pair] = max / 127;
    for (let i = 0; i < SIZE; i++)
        bytes.writeInt8(Math.max(-127, Math.min(127, Math.round(weights[pair][i] / scales[pair]))), pair * SIZE + i);
    bytes.writeFloatLE(scales[pair], SIZE * 2 + pair * 4);
    bytes.writeFloatLE(bias[pair], SIZE * 2 + 8 + pair * 4);
}
mkdirSync('.agents/out/language-v3/search', { recursive: true });
writeFileSync(`.agents/out/language-v3/search/nonlatin-ml${process.argv.includes('--media') ? '-media' : ''}.bin`, bytes);
console.log(JSON.stringify({ counts: [...counts], bytes: bytes.length, scales: [...scales], bias: [...bias] }));
