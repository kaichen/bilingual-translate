// 与小网络使用相同的训练样本和输入特征，仅去掉隐藏层。
import { readFileSync } from 'node:fs';
import { grams } from './common.mjs';
import { LANGS } from './code.mjs';
const N = 1024;
export function linearClassifier() {
    const bytes = readFileSync('.agents/out/language-v1/search/linear.bin');
    if (bytes.length !== (N * LANGS.length + LANGS.length) * 4) throw new Error('线性权重长度不正确');
    const weights = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    return (text, page, local) => {
        const clean = text.toLowerCase().replace(/\s+/gu, ' ').trim();
        if (!/\p{L}/u.test(clean)) return {lang: undefined, nn: 0};
        const x = new Float32Array(N);
        let count = 0;
        grams(clean, h => {x[h % N]++; count++;});
        const scores = new Float64Array(LANGS.length), scale = Math.sqrt(Math.max(1, count));
        for (let k = 0; k < LANGS.length; k++) {
            let v = weights[N * LANGS.length + k];
            for (let i = 0; i < N; i++) if (x[i]) v += x[i] / scale * weights[i * LANGS.length + k];
            if (LANGS[k] === page) v += 0.1;
            if (LANGS[k] === local) v += 0.2;
            scores[k] = v;
        }
        let best = 0;
        for (let k = 1; k < LANGS.length; k++) if (scores[k] > scores[best]) best = k;
        return {lang: LANGS[best], nn: 0};
    };
}
