// 离线探索：可观察的语义边界、低把握拒判与原文范围的保守回退。
import { LANGS } from '../../search/code.mjs';
import { compactClassifier } from '../../compact.mjs';
import { linearClassifier } from '../linear.mjs';
import { sentenceCuts, scriptLanguage } from '../../decision.mjs';
import { evidence } from '../../search/evidence.mjs';

const letter = /\p{L}/u;
const knownScript = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const otherScript = /[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}\P{L}]/u;

export function partitions(text, hints = [], slots = []) {
    if (!slots.length) return sentenceCuts(text, hints);
    const cuts = new Set([0, text.length]);
    let last = 0;
    for (const slot of slots) {
        if (!Number.isInteger(slot.start) || !Number.isInteger(slot.end) || slot.start < last || slot.end > text.length || slot.end <= slot.start ||
            !text.slice(slot.start, slot.end).isWellFormed()) throw new RangeError('无效语义区间');
        cuts.add(slot.start); cuts.add(slot.end); last = slot.end;
    }
    // 所给区间是已知的完整语义单元，不再推测其内部文本边界。
    return [...cuts].sort((a, b) => a - b);
}

function translate(lang, to, sources) {
    return lang !== to && (!sources.length || sources.includes(lang));
}

export function actionScores(scores, {to, sources}) {
    let send = -Infinity, skip = -Infinity;
    for (let i = 0; i < LANGS.length; i++) {
        if (translate(LANGS[i], to, sources)) send = Math.max(send, scores[i]);
        else skip = Math.max(skip, scores[i]);
    }
    return {send, skip};
}

// 未知或低置信语言不用于排除原文；除非目标语本身有足够证据。
export function decide(scores, policy, targetGap, sourceGap = targetGap) {
    const {send, skip} = actionScores(scores, policy);
    const index = LANGS.indexOf(policy.to);
    const targetScore = index < 0 ? -Infinity : scores[index];
    const minGap = targetScore >= skip ? targetGap : sourceGap;
    return !Number.isFinite(skip) || skip - send <= minGap;
}

// 固定配置供独立重放；分类器和策略也可以通过 makeModel 注入。
const base = {model: 'domain', coherent: true, coherentMin: 100, scriptBias: true, alpha: true, openLimit: 1.5};
const short = {shortGap: 5, shortSourceGap: 2.5, adaptive: true};
export const CONFIGS = {
    wide: {...base, model: 'wide'},
    control: {...base, model: 'control', openLimit: 0},
    domain: {...base, openLimit: 0},
    open: {...base},
    hybrid: {...base, openLimit: 0, gap: 1, route: 2},
    adapt5: {...base, ...short},
    han2: {...base, ...short, hanGap: 2},
    han3: {...base, ...short, hanGap: 3},
    han35: {...base, ...short, hanGap: 3.5},
};

export function create(api, name = 'domain', domain) {
    if (!Object.hasOwn(CONFIGS, name)) throw new Error('未知候选');
    const options = CONFIGS[name];
    const linear = options.model === 'wide' ? compactClassifier('wide-linear') :
        options.model === 'domain' && domain ? domain : linearClassifier(options.model);
    const neural = options.route ? compactClassifier('tiny') : undefined;
    return makeModel(linear, neural, options);
}

export function shortPolicy(n, options = {}) {
    const {gap = 0, sourceGap = gap, shortGap = gap, shortSourceGap = sourceGap, adaptive = false} = options;
    const scale = adaptive ? Math.sqrt(5 / Math.max(5, n)) : 1;
    return n < 60 ? {targetGap: shortGap * scale, sourceGap: shortSourceGap * scale} : {targetGap: gap, sourceGap};
}

export function makeModel(linear, neural, options = {}) {
    const {route = 0, coherent = false, openLimit = 0, alpha = false, scriptBias = false, coherentMin = 0, hanGap} = options;
    function classify(text, page, local, policy) {
        if (!letter.test(text)) return {lang: undefined, send: false, nn: 0};
        const clean = evidence(text);
        if (otherScript.test(clean)) {
            const characters = [...clean].filter(c => letter.test(c));
            const unfamiliar = characters.filter(c => otherScript.test(c)).length;
            if (unfamiliar * 10 >= characters.length || characters.length < 20) {
                // 未知文字与已选语言完全不共用字系时，可以确定不在列表内。
                const excluded = policy?.sources.length && policy.sources.every(s => LANGS.includes(s)) && !knownScript.test(clean);
                return {lang: undefined, send: !excluded, nn: 0};
            }
        }
        if (alpha) {
            const cyrillic = clean.match(/\p{Script=Cyrillic}/gu) ?? [];
            const unfamiliar = cyrillic.filter(c => !/[А-Яа-яЁёІіЇїЄєҐґ]/u.test(c)).length;
            if (unfamiliar >= Math.min(2, Math.ceil(cyrillic.length * 0.05)) && unfamiliar > 0) {
                const excluded = policy?.sources.length && policy.sources.every(s => LANGS.includes(s));
                return {lang: undefined, send: !excluded, nn: 0};
            }
        }
        if (scriptBias) {
            const kana = (clean.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
            const hangul = (clean.match(/\p{Script=Hangul}/gu) ?? []).length;
            const han = (clean.match(/\p{Script=Han}/gu) ?? []).length;
            const latin = (clean.match(/\p{Script=Latin}/gu) ?? []).length;
            const cyrillic = /\p{Script=Cyrillic}/u.test(clean);
            const script = !cyrillic && !hangul && kana >= 2 && (kana + han) * 2 >= latin ? 'ja' :
                !cyrillic && !kana && hangul >= 3 && hangul * 2 >= latin ? 'ko' : undefined;
            if (script) return {lang: script, send: policy ? translate(script, policy.to, policy.sources) : true, nn: 0};
        }
        let result;
        if (openLimit && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(clean)) {
            const n = [...clean.matchAll(/\p{L}/gu)].length;
            if (n >= 60) {
                result ??= linear(clean, page, local);
                const ranked = Array.from(result.scores).sort((a, b) => b - a);
                const scale = Math.sqrt(n);
                if (ranked[0] / scale < openLimit && (ranked[0] - ranked[1]) / scale < 0.5) {
                    const excluded = policy?.sources.length && policy.sources.every(s => LANGS.includes(s));
                    return {lang: undefined, send: !excluded, nn: 0};
                }
            }
        }
        const script = scriptLanguage(clean);
        if (script === 'other') return {lang: undefined, send: true, nn: 0};
        if (script) return {lang: script, send: policy ? translate(script, policy.to, policy.sources) : true, nn: 0};
        result ??= linear(clean, page, local);
        if (!policy) return result;
        const n = [...clean.matchAll(/\p{L}/gu)].length;
        let {targetGap, sourceGap: exclusionGap} = shortPolicy(n, options);
        if (hanGap !== undefined && policy.to === 'zh-Hans') {
            const han = (clean.match(/\p{Script=Han}/gu) ?? []).length;
            if (han >= 2 && han * 2 >= n && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(clean)) {
                targetGap = Math.min(targetGap, hanGap);
            }
        }
        const {send, skip} = actionScores(result.scores, policy);
        if (neural && Math.abs(skip - send) < route) result = neural(clean, page, local);
        // 原文列表含未覆盖语言时，不能排除它可能是原文。
        if (policy.sources.some(s => !LANGS.includes(s)) && result.lang !== policy.to) return {...result, send: true};
        return {...result, send: decide(result.scores, policy, targetGap, exclusionGap)};
    }
    return {
        identify({text, page, local}) { return classify(text, page, local).lang; },
        predict({text, to, sources = [], page, local, hints = [], slots = []}) {
            let cuts = partitions(text, hints, slots);
            if (coherent && !slots.length && !hints.length && cuts.length > 2) {
                const total = [...text.matchAll(/\p{L}/gu)].length;
                const strong = new Set();
                for (let i = 0; total >= coherentMin && i + 1 < cuts.length; i++) {
                    const part = text.slice(cuts[i], cuts[i + 1]);
                    const n = [...part.matchAll(/\p{L}/gu)].length;
                    if (n < 10 || n < total * 0.2) continue;
                    const clean = evidence(part);
                    if (otherScript.test(clean)) { strong.add('unknown'); continue; }
                    const script = scriptLanguage(clean);
                    if (script) { strong.add(script); continue; }
                    const result = linear(clean, page, local);
                    const scores = Array.from(result.scores).sort((a,b) => b-a);
                    if (scores[0] - scores[1] >= 3) strong.add(result.lang);
                }
                // 只有两个有充分文字证据的不同语种，才将无 DOM 边界的内容拆分。
                if (total >= coherentMin && strong.size < 2) cuts = [0, text.length];
            }
            const ranges = [];
            let calls = 0;
            for (let i = 0; i + 1 < cuts.length; i++) {
                const start = cuts[i], end = cuts[i + 1], part = text.slice(start, end);
                if (!letter.test(part)) continue;
                const slot = slots.find(s => s.start <= start && s.end >= end);
                const hint = hints.find(h => h.start <= start && h.end >= end);
                const result = classify(part, page, slot?.lang ?? hint?.lang ?? local, {to, sources});
                calls += result.nn;
                if (result.send) ranges.push([start, end]);
            }
            return {ranges, nn: calls};
        },
    };
}
