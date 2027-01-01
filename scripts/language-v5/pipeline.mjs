import { candidates as previous, create as base } from '../language-v4/pipeline.mjs';
import { classifier } from '../language-v3/latin.mjs';
import { lexicon, scoreLatin } from '../language-v3/lexicon.mjs';
import { body, letters } from '../language-v3/evidence.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';

export { resources } from '../language-v4/pipeline.mjs';

const imprints = previous.imprints;
const cautious = {...imprints, cautious: true};
const syntax = {...cautious, syntax: true};
export const candidates = {syntax, cautious, imprints};

// 仅复查完整语义单元。保留底层的分段、显式来源决策和实际前向次数。
export function review(input, decision, audit) {
    if (input.sources?.length || input.hints?.length || input.text.length < 60) return decision;
    const slots = input.slots?.length ? input.slots : [{start: 0, end: input.text.length}];
    let ranges = decision.ranges;
    for (const {start, end} of slots) {
        if (end - start < 60) continue;
        const part = input.text.slice(start, end);
        if (letters(part) < 60) continue;
        const index = ranges.findIndex(([a, b]) => a < end && b > start);
        const sent = index >= 0;
        if (sent && (ranges[index][0] !== start || ranges[index][1] !== end)) continue;
        const send = audit(part, input.to, sent);
        if (send === sent) continue;
        if (sent) ranges = ranges.toSpliced(index, 1);
        else ranges = [...ranges, [start, end]].sort(([a], [b]) => a - b);
    }
    return ranges === decision.ranges ? decision : {...decision, ranges};
}

// 专名来自不同语言时，分开检查小写词。禁止让书目、异文字母或本地数字单独触发同语跳过。
export function sentence(part, score) {
    if (!/\b(?:they|she|he|is|was|were|has|had|this|are|its|his|her|it|who|which|their|will|became|have|with|later|during)\b/iu.test(part) ||
        /[^\p{Script=Latin}\P{L}]|[ʻʽ।॥។]/u.test(part) || /[^\d\P{Nd}]/u.test(part.normalize('NFKC')) ||
        /\b(?:isbn|doi|issn|oclc|pmid|vol|pp)\b|\d{2,4}[—–-]\d{2,4}\b/iu.test(part) ||
        (part.match(/(?<!\p{L})\p{Lu}\p{Ll}+/gu) ?? []).length < 3) return false;
    const words = part.match(/(?<!\p{L})\p{Ll}+/gu) ?? [];
    if (words.length < 3) return false;
    const text = words.join(' '), size = letters(text);
    if (size < 10) return false;
    const {lang, coverage, margin} = score(text);
    return lang === 'en' && coverage > .65 && margin > Math.sqrt(size);
}

export function create(data, options) {
    const original = base(data, options);
    if (!options.cautious) return original;
    const latin = classifier(data.latin), lookup = lexicon(data.technical), profile = vocabulary(data.vocabulary);
    const score = s => scoreLatin(s, latin, lookup, options.weight, options.bias);

    function audit(part, to, sent) {
        if (options.syntax && ((to === 'en' && sent) || (to === 'fr' && !sent)) &&
            sentence(part, score)) return to !== 'en';
        if (sent || (to !== 'en' && to !== 'fr')) return sent;
        const text = body(part);
        if (to === 'en') {
            const mark = /[ʻʽ]/u.test(part);
            if (!mark && text === part) return false;
            const {lang, margin} = score(text);
            if (lang !== 'en') return false;
            if (mark && margin < 2 * Math.sqrt(letters(text))) return true;
            // 剥离括注后才变成英语时，不能仅据删减后的片段跳过整段。
            const raw = text !== part && score(part).lang;
            return !!raw && raw !== lang;
        }
        if ((part.match(/[êôâûî]/giu) ?? []).length < 2) return false;
        const {lang, coverage, margin} = score(text);
        if (lang !== 'fr') return false;
        return (coverage < .65 && margin < 1.5 * Math.sqrt(letters(text))) ||
            ((part.match(/[ôâû]/giu) ?? []).length >= 2 && profile(text, lang).grams < .68);
    }

    return {predict(input) {
        const result = original.predict(input);
        return input.to === 'en' || input.to === 'fr' ? review(input, result, audit) : result;
    }};
}
