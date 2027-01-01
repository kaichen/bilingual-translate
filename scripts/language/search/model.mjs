// 离线候选入口，只加载对应方案的权重。
import { create as code, classify as classifyCode, assess, loadWeights as loadCode } from './code.mjs';
import { create as nn, classify as classifyNN, loadWeights as loadNN } from './nn.mjs';
import { makeModel } from './common.mjs';
import { split } from './split.mjs';
import { compactClassifier } from '../compact.mjs';
import { linearClassifier } from './linear.mjs';
import { evidence } from './evidence.mjs';

const sentenceSplit = (text, hints) => split(text, hints, 'sentences');
const refinedSplit = (text, hints) => split(text, hints, 'refined');

export function create(api, name = 'code') {
    if (name === 'code') return code(api);
    if (name === 'nn') return nn(api);
    if (name === 'linear') return makeModel(linearClassifier(), sentenceSplit);
    if (name === 'nn-sentences') {
        const weights = loadNN();
        return makeModel((text, page, local) => ({lang: classifyNN(text, page, local, weights), nn: 1}), sentenceSplit);
    }
    if (name === 'split' || name === 'sentences' || name === 'code-script') {
        const weights = loadCode();
        return makeModel((text, page, local) => ({
            lang: classifyCode(name === 'code-script' ? evidence(text) : text, page, local, weights), nn: 0,
        }), name === 'code-script' ? refinedSplit : (text, hints) => split(text, hints, name));
    }
    if (name === 'fixed') {
        const codeWeights = loadCode(), nnWeights = loadNN();
        return makeModel((text, page, local) => {
            const latin = /\p{Script=Latin}/u.test(text) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/u.test(text);
            return latin ? {lang: classifyNN(text, page, local, nnWeights), nn: 1} :
                {lang: classifyCode(text, page, local, codeWeights), nn: 0};
        }, sentenceSplit);
    }
    if (name === 'compact' || name === 'compact-refined' || name === 'compact-script') {
        const infer = compactClassifier();
        return makeModel((text, page, local) => infer(name === 'compact-script' ? evidence(text) : text, page, local),
            name === 'compact' ? sentenceSplit : refinedSplit);
    }
    const match = /^compact-script-(\d+(?:\.\d+)?)$/.exec(name);
    if (match && Number.isFinite(Number(match[1])) && Number(match[1]) > 0) {
        const threshold = Number(match[1]);
        const weights = loadCode(), infer = compactClassifier();
        return makeModel((text, page, local) => {
            text = evidence(text);
            const result = assess(text, page, local, weights);
            return result && result.margin < threshold ? infer(text, page, local) : {lang: result?.lang, nn: 0};
        }, refinedSplit);
    }
    throw new Error('未知候选或无效阈值：' + name);
}
