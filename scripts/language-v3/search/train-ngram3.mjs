// 将开放文本或通用词频压缩成 1–3 字的两组对数似然，训练时不读取开发样本。
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { features, SIZE } from './chargram.mjs';
const freq = process.argv.includes('--freq');
const counts = Array.from({ length: 4 }, () => new Float64Array(SIZE));
const totals = Array.from({ length: 4 }, () => new Float64Array(3));
const region = i => i < 4096 ? 0 : i < 12288 ? 1 : 2;
const labels = new Map([['zh-Hans', 0], ['ja', 1], ['ru', 2], ['uk', 3]]);
let used = 0;
async function add(path, k) {
    for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
        let text, lang, weight = 1;
        if (freq) {
            const at = line.lastIndexOf('\t');
            if (at < 0)
                continue;
            text = line.slice(0, at);
            const cb = Number(line.slice(at + 1));
            if (!Number.isFinite(cb))
                continue;
            weight = 10 ** (-cb / 200);
            lang = k;
        }
        else {
            const row = JSON.parse(line);
            text = row.text;
            lang = labels.get(row.lang);
            if (lang === undefined)
                continue;
        }
        for (const id of features(text, lang < 2 ? 'han' : 'cyr')) {
            counts[lang][id] += weight;
            totals[lang][region(id)] += weight;
        }
        used++;
    }
}
if (freq)
    for (const [i, lang] of ['zh', 'ja', 'ru', 'uk'].entries())
        await add(`.agents/out/language-v3/open/freq-${lang}.tsv`, i);
else {
    const files = ['.agents/out/language-v1/open/train.jsonl', '.agents/out/language-v2/open/train.jsonl', '.agents/out/language-v3/open/kde.jsonl'];
    if (process.argv.includes('--media'))
        files.push('.agents/out/language-v3/open/media.jsonl');
    for (const file of files)
        await add(file);
}
const result = new Int8Array(SIZE * 2), smooth = .005;
for (let pair = 0; pair < 2; pair++)
    for (let i = 0; i < SIZE; i++) {
        const a = pair * 2, b = a + 1, k = region(i), width = k === 1 ? 8192 : 4096;
        const p = (1 - smooth) * counts[a][i] / totals[a][k] + smooth / width;
        const q = (1 - smooth) * counts[b][i] / totals[b][k] + smooth / width;
        result[pair * SIZE + i] = Math.max(-127, Math.min(127, Math.round(16 * Math.log(p / q))));
    }
mkdirSync('.agents/out/language-v3/search', { recursive: true });
writeFileSync(`.agents/out/language-v3/search/ngram3-${freq ? 'freq' : process.argv.includes('--media') ? 'media' : 'train'}.bin`, result);
console.log(JSON.stringify({ used, bytes: result.byteLength }));
