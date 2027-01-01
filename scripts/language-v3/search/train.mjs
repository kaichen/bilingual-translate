// 只读取开放训练集，汇总单字与邻接双字，不保存任何原文。
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { features, SIZE } from './weights.mjs';

const counts = Array.from({length:4}, () => new Float64Array(SIZE));
const totals = new Float64Array(4);
const labels = new Map([['zh-Hans',0], ['ja',1], ['ru',2], ['uk',3]]);
let used = 0;
for (const path of ['.agents/out/language-v1/open/train.jsonl', '.agents/out/language-v2/open/train.jsonl']) {
    for await (const line of createInterface({input:createReadStream(path), crlfDelay:Infinity})) {
        const row = JSON.parse(line), k = labels.get(row.lang);
        if (k === undefined) continue;
        for (const f of features(row.text, k < 2 ? 'han' : 'cyr')) { counts[k][f]++; totals[k]++; }
        used++;
    }
}
const result = new Int8Array(SIZE * 2), alpha = 1;
for (let pair = 0; pair < 2; pair++) {
    const a = pair * 2, b = a + 1;
    for (let i = 0; i < SIZE; i++) {
        const x = (counts[a][i] + alpha) / (totals[a] + alpha * SIZE);
        const y = (counts[b][i] + alpha) / (totals[b] + alpha * SIZE);
        result[pair * SIZE + i] = Math.max(-127, Math.min(127, Math.round(12 * Math.log(x/y))));
    }
}
const out = '.agents/out/language-v3/search';
mkdirSync(out, {recursive:true});
writeFileSync(out + '/pairs.bin', result);
console.log(JSON.stringify({used, totals:[...totals], bytes:result.byteLength}));
