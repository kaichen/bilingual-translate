import { classes, latin, words } from './latin.mjs';

export const inputSize = 48, hiddenSize = 16;
const start = (inputSize + 1) * hiddenSize;
export const parameters = start + (hiddenSize + 1) * classes;

// 复核器只看基础模型、训练词表以及当前片段内可观察的词形，不读取生成器偏好。
export function signals(text, models, raw) {
    const tokens = words(text);
    const values = new Float64Array(inputSize);
    const n = tokens.length;
    let matched = 0;
    function relative(scores, offset, scale) {
        const best = Math.max(...scores);
        for (let k = 0; k < classes; k++) values[offset + k] += Math.max(-2, (scores[k] - best) / scale);
    }
    relative(raw.scores, 0, 6);
    relative(models.latin(tokens), 6, 6);
    for (const token of tokens) {
        const penalty = models.lookup(token);
        const pred = models.latin([token]);
        const max = Math.max(...pred);
        for (let k = 0; k < classes; k++) {
            if (penalty) {
                values[12 + k] -= penalty[k] / (96 * n);
                values[18 + k] += Number(penalty[k] <= 19) / n;
            }
            values[24 + k] += Number(pred[k] === max) / n;
        }
        if (penalty) matched++;
    }
    for (const [index, lang] of ['en', 'fr'].entries()) {
        const {words, frequent, grams} = models.profile(text, lang);
        values.set([words, frequent, grams], 30 + index * 3);
    }
    const forms = text.normalize('NFC').match(/\p{Script=Latin}+/gu) ?? [];
    const share = re => forms.filter(s => re.test(s)).length / (forms.length || 1);
    values.set([matched / n, Math.min(n, 6) / 6, share(/^\p{Lu}/u), share(/^\p{Lu}+$/u),
        share(/^\p{Lu}\p{Ll}+$/u), share(/[^\x00-\x7f]/u), Number(/[«»]|\s[:?!]/u.test(text)),
        Number(/\d/u.test(text)), Number(/[äöüß]/iu.test(text)), Number(/[çèéêâàœîû]/iu.test(text)),
        Number(/[áíúñ¿¡]/iu.test(text)), Number(/[ãõ]/iu.test(text))], 36);
    return values;
}

export function forward(params, input, hidden, logits) {
    for (let h = 0; h < hiddenSize; h++) {
        let sum = params[h];
        for (let i = 0; i < inputSize; i++) sum += input[i] * params[(i + 1) * hiddenSize + h];
        hidden[h] = Math.tanh(sum);
    }
    for (let k = 0; k < classes; k++) {
        let sum = params[start + k];
        for (let h = 0; h < hiddenSize; h++) sum += hidden[h] * params[start + (h + 1) * classes + k];
        logits[k] = sum;
    }
}

export function calibrator(bytes) {
    if (bytes.byteLength !== parameters * 4) throw new RangeError('复核器权重长度不符');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const params = Float32Array.from({length: parameters}, (_, i) => view.getFloat32(4 * i, true));
    return (text, models, raw, factor = 1) => {
        const residual = new Float64Array(classes);
        forward(params, signals(text, models, raw), new Float64Array(hiddenSize), residual);
        const scores = raw.scores.map((s, i) => s + factor * residual[i]);
        const [first, second] = scores.slice().sort().reverse();
        return {...raw, scores, lang: latin[scores.indexOf(first)], margin: first - second};
    };
}
