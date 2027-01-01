// 目标语和来源偏好只控制是否需要消歧，不进入文本分类器。
import { compactClassifier } from './compact.mjs';
import { LANGS, assess, loadWeights } from './search/code.mjs';
import { makeModel, shouldSend } from './search/common.mjs';
import { evidence } from './search/evidence.mjs';
import { split } from './search/split.mjs';

const eastAsian = String.raw`[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2}`;
const cyrillic = String.raw`\p{Script=Cyrillic}{2}`;
const scriptBoundary = new RegExp(`(?<=${eastAsian})(?=${cyrillic})|(?<=${cyrillic})(?=${eastAsian})`, 'gu');

export function sentenceCuts(text, hints) {
    const cuts = new Set(split(text, hints, 'refined'));
    const fixed = new Set(hints.flatMap(h => [h.start, h.end]));
    // 句号后可能还有引号、破折号或其他分隔符。数字后必须有空白，避开小数点。
    for (const m of text.matchAll(/(?<=\p{L})\.(?=[\s\p{P}]*\p{L})|(?<=\p{N})\.(?=\s+\p{L})/gu)) {
        cuts.add(m.index + 1);
    }
    for (const m of text.matchAll(/(?<!\p{L})\p{L}\.(?=\p{L}\.)/gu)) {
        const at = m.index + m[0].length;
        if (!fixed.has(at)) cuts.delete(at);
    }
    // 西里尔文与东亚文字相邻时，连续两字以上可作为句界。
    for (const m of text.matchAll(scriptBoundary)) cuts.add(m.index);
    const bounds = [...cuts].sort((a, b) => a - b);
    // 紧接东亚正文的单个人名通常仍是句子的一部分。保留显式 DOM 边界。
    for (let i = 1; i < bounds.length - 1; i++) {
        const at = bounds[i];
        if (fixed.has(at)) continue;
        if (/^[^\p{L}]*\p{Lu}\p{Ll}{2,}$/u.test(text.slice(bounds[i - 1], at)) &&
            /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2}/u.test(text.slice(at, bounds[i + 1]))) {
            cuts.delete(at);
        }
    }
    return bounds.filter(at => cuts.has(at));
}

export function scriptLanguage(text) {
    const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
    const hangul = /\p{Script=Hangul}/u.test(text);
    // 这 11 种语言都不使用的文字体系，无需强猜其中一种。
    if (!kana && !hangul && !/[\p{Script=Han}\p{Script=Cyrillic}\p{Script=Latin}]/u.test(text) && /\p{L}/u.test(text)) return 'other';
    if (kana === hangul || /(?=\p{L})[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}]/u.test(text)) return;
    return kana ? 'ja' : 'ko';
}

// 比较最佳语种与能改变动作的最佳备选。单语诊断不接收偏好，改用前两名分差。
export function actionGap({ lang, scores }, policy) {
    const send = policy && shouldSend(lang, policy);
    let alternative = -Infinity;
    for (const [index, label] of LANGS.entries()) {
        if (policy ? send !== shouldSend(label, policy) : label !== lang) {
            alternative = Math.max(alternative, scores[index]);
        }
    }
    return scores[LANGS.indexOf(lang)] - alternative;
}

export function combine(primary, secondary, threshold, factor) {
    return (text, page, local, policy) => {
        const first = primary(text, page, local);
        if (!first.scores || actionGap(first, policy) >= threshold) return first;
        const next = secondary(text, page, local);
        if (!factor) return next;
        let best = -Infinity, lang;
        for (const [i, label] of LANGS.entries()) {
            const score = factor * first.scores[i] + next.scores[i];
            if (score > best) { best = score; lang = label; }
        }
        return { lang, nn: next.nn };
    };
}

export function create(api, name) {
    let infer;
    if (name === 'rules') {
        infer = (text, page, local, policy) => policy ?
            { send: !api.shouldSkipTranslation(text, policy.to, policy.sources, () => local ?? page), nn: 0 } :
            { lang: api.detectTextLanguage(text, local ?? page)?.language, nn: 0 };
    } else if (name === 'stats') {
        const weights = loadWeights();
        infer = (text, page, local) => ({ lang: assess(text, page, local, weights)?.lang, nn: 0 });
    } else if (['compact', 'wide-linear', 'tiny'].includes(name)) {
        infer = compactClassifier(name);
    } else {
        const match = /^blend-(0\.5|1|2|4|6)-(0|1|2|4)$/.exec(name);
        if (!match) throw new Error('未知路由 ' + name);
        infer = combine(compactClassifier('wide-linear'), compactClassifier('tiny'), Number(match[1]), Number(match[2]));
    }
    return makeModel((text, page, local, policy) => {
        const clean = evidence(text);
        const lang = scriptLanguage(clean);
        return lang ? { lang, nn: 0 } : infer(clean, page, local, policy);
    }, sentenceCuts);
}
