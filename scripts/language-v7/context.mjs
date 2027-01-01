// 只在书目或专名列表缺少独立句法时考虑上下文。完整外语句、局部选区和用户原文列表保持原判。
import { body, letters, classify, scripts } from '../language-v3/evidence.mjs';
import { classifier } from '../language-v3/latin.mjs';
import { lexicon, scoreLatin } from '../language-v3/lexicon.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';
import { classify as nonLatin } from '../language-v4/nonlatin.mjs';
import { refine } from '../language-v4/paragraph.mjs';
import { edition, formatting } from '../language-v6/pipeline.mjs';

const year = /\b(?:1[5-9]|20)\d\d\b/u;
const publication = /\b(?:isbn|issn|doi|oclc|pmid|vol|pp)\b|(?<!\p{L})[pс]\.\s*\d+|\s\/\/\s|[,;:]\s*\d{2,4}[-—–]\d+/iu;
const initial = /(?:^|\P{L})\p{Lu}\.\s*\p{Lu}\.|\p{Lu}[\p{L}-]+,\s*\p{Lu}\./u;
const grammar = /(?<!\p{L})(?:is|are|was|were|did|does|has|had|have|been|who|this|he|she|they|when|which|it|its|their|her|his|we|will|could|can|should|would|that|where|became|это|был[аио]?|которая|его|они|что|который|является|входит|она|также|будет|являлся|как|ainsi|elle|ils|est|sont|avait|ont|était|été|aussi|dont|sur|pour|quand|il|ne|depuis|qui|selon)(?!\p{L})/u;
const sentence = /(?:\p{Ll}{2,}\s+){5,}\p{Ll}{2,}/u;
const capped = s => {
    const words = s.match(/\p{L}+/gu) ?? [];
    return words.filter(w => /^\p{Lu}/u.test(w)).length / Math.max(words.length, 1);
};

function reference(s) {
    return publication.test(s) || initial.test(s) || (year.test(s) && capped(s) > .35);
}

export function entry(s) {
    if (s.length < 60 || !reference(s)) return false;
    if (edition(s) || formatting(s)) return false;
    if (grammar.test(s.toLowerCase()) || /[。！？]/u.test(s) || sentence.test(s)) return false;
    if (/(?:\p{Ll}{2,}[\s,]+){3,}\p{Ll}{2,}[.!?]\s+\p{Lu}/u.test(s)) return false;
    // 即便书目使用英文句号，正文自身的书写系统仍是独立证据。
    const n = letters(s);
    if (n < 60 || n - (s.match(/[\p{Script=Latin}\p{Script=Cyrillic}]/gu) ?? []).length >= 20) return false;
    return !/[.!?]\s+\p{Lu}\p{Ll}+\s+\p{Ll}+\s+\p{Ll}+\s+\p{Ll}+/u.test(s);
}

function narrative(s) {
    return letters(s) > 70 && capped(s) < .4 && !publication.test(s) && !initial.test(s);
}

// 相邻书目只提供列表结构，不提供第二份正文语言证据。有独立短语时保留本段判断。
function sequence(text, next) {
    if (next === text || !reference(next) || capped(next) <= .4 || capped(text) <= .35) return false;
    return !/\b(?:in|for|of|with|from|by|to|on)\s+the\b|\b(?:de|dans|pour|avec)\s+(?:la|les|le)\b/iu.test(text);
}

// 邻段不经翻译调度或短句 NN，复用原模型的长段分类器。只返回局部语种证据。
export function reader(data, options) {
    const models = {
        latin: classifier(data.latin), lookup: lexicon(data.technical),
        profile: vocabulary(data.vocabulary), nonLatin: nonLatin(data.sparse),
    };
    function read(text) {
        const result = refine(text, classify(text, models, options), models, options);
        if (result.lang || result.possible) return result.lang;
        const n = letters(text);
        const {han, kana, hangul, cyr, lat} = scripts(text);
        if (n - han - kana - hangul - cyr - lat > .2 * n) return 'other';
        if (n > 90 && lat + cyr > .9 * n &&
            ['en', 'fr', 'ru'].every(lang => models.profile(text, lang).grams < .45)) return 'other';
    }
    // 对暂时无法确认的专名列表，复核原文自己的字符方向，不让邻段单独提供语种。
    read.supports = (text, to) => {
        if (!['en', 'fr', 'ru'].includes(to) || read(text)) return false;
        const possible = classify(text, models, options).possible;
        if (possible) return possible === to;
        const part = body(text);
        return to !== 'ru' && scripts(part).lat > .75 * letters(part) &&
            scoreLatin(part, models.latin, models.lookup, options.weight, options.bias).lang === to;
    };
    return read;
}

export function names(text) {
    return text.length >= 60 && /[,;:]/u.test(text) && capped(text) >= .3 && letters(text) >= 60 &&
        !edition(text) && !formatting(text);
}

function reviewNames(text, to, neighbors, read, mode, sent) {
    const [first, next] = neighbors;
    if (!narrative(first)) return;
    const lead = read(first);
    if (!lead) return;
    if (sent) {
        if (next && lead === to && read(next) === to && read.supports(text, to)) return false;
    } else if (mode === 'index' && lead !== to && letters(first) > 84 && !grammar.test(text.toLowerCase())) {
        // 不同语种的首段只能让缺少语法的名单回退送译。冲突的正文不表决。
        if (!next || !narrative(next) || read(next) === lead) return true;
    }
}

export function contextual(input, decision, read, mode) {
    const {text, to, neighbors, slots, hints, sources} = input;
    if (!neighbors?.length || sources?.length || slots?.length || hints?.length || input.page || input.local) return decision;
    if (decision.ranges.length && (decision.ranges.length !== 1 ||
        decision.ranges[0][0] !== 0 || decision.ranges[0][1] !== text.length)) return decision;
    if (mode === 'index' || mode === 'roster') {
        if (names(text)) {
            const send = reviewNames(text, to, neighbors, read, mode, !!decision.ranges.length);
            if (send !== undefined) return {...decision, ranges: send ? [[0, text.length]] : []};
        }
        mode = 'list';
    }
    if (!entry(text)) return decision;
    const voices = neighbors.filter(narrative);
    if (!voices.length) return decision;
    const lang = read(voices[0]);
    if (!lang || (voices.length === 2 && read(voices[1]) !== lang)) return decision;
    if (voices.length !== 2) {
        if (mode === 'agree' || (mode === 'pair' && neighbors.length < 2)) return decision;
        // 单段正文只支持回退。连续的独立书目另作列表实验，两条都需要专名和出版格式。
        if (lang === to && !(mode === 'list' && voices[0] === neighbors[0] && neighbors.length === 2 &&
            sequence(text, neighbors[1]))) {
            return decision;
        }
    }
    const send = lang !== to;
    if (send === Boolean(decision.ranges.length)) return decision;
    return {...decision, ranges: send ? [[0, text.length]] : []};
}
