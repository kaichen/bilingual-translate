// 固定读取各语言通用词频前 20,000 个有效词，输出聚合表。
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { hashes, SIZE } from './cyr-lexical.mjs';
const counts = [new Float64Array(SIZE), new Float64Array(SIZE)], totals = [0, 0], seen = [];
for (const [k, lang] of ['ru', 'uk'].entries()) {
    let n = 0;
    for await (const line of createInterface({ input: createReadStream(`.agents/out/language-v3/open/freq-${lang}.tsv`), crlfDelay: Infinity })) {
        const at = line.lastIndexOf('\t');
        if (at < 0)
            continue;
        const word = line.slice(0, at).normalize('NFC'), centibel = Number(line.slice(at + 1));
        if (!Number.isFinite(centibel) || !/^\p{Script=Cyrillic}{2,}$/u.test(word))
            continue;
        const weight = 10 ** (-centibel / 200);
        for (const id of hashes(word)) {
            counts[k][id] += weight;
            totals[k] += weight;
        }
        if (++n >= 20000)
            break;
    }
    seen.push(n);
    if (n !== 20000)
        throw new Error('词频来源不足 ' + lang);
}
const result = new Int8Array(SIZE), smooth = .02;
for (let i = 0; i < SIZE; i++) {
    const a = (1 - smooth) * counts[0][i] / totals[0] + smooth / SIZE;
    const b = (1 - smooth) * counts[1][i] / totals[1] + smooth / SIZE;
    result[i] = Math.max(-127, Math.min(127, Math.round(16 * Math.log(a / b))));
}
mkdirSync('.agents/out/language-v3/search', { recursive: true });
writeFileSync('.agents/out/language-v3/search/cyr-lexical.bin', result);
console.log(JSON.stringify({ seen, bytes: result.byteLength }));
