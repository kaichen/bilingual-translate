// 只在书目或专名列表缺少独立句法时考虑上下文。完整外语句、局部选区和用户原文列表保持原判。
import { letters, classify } from '../language-v3/evidence.mjs';
import { classifier } from '../language-v3/latin.mjs';
import { lexicon } from '../language-v3/lexicon.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';
import { classify as nonLatin } from '../language-v4/nonlatin.mjs';
import { refine } from '../language-v4/paragraph.mjs';

const year = /\b(?:1[5-9]|20)\d\d\b/u;
const publication = /\b(?:isbn|issn|doi|oclc|pmid|vol|pp)\b|(?<!\p{L})[pс]\.\s*\d+|\s\/\/\s|[,;:]\s*\d{2,4}[-—–]\d+/iu;
const initial = /(?:^|\P{L})\p{Lu}\.\s*\p{Lu}\.|\p{Lu}[\p{L}-]+,\s*\p{Lu}\./u;
const grammar = /(?<!\p{L})(?:is|are|was|were|did|does|has|had|have|been|who|this|he|she|they|when|which|it|its|their|her|his|we|will|could|can|should|would|that|where|became|это|был[аио]?|которая|его|они|что|который|является|входит|она|также|будет|являлся|как|ainsi|elle|ils|est|sont|avait|ont|était|été|aussi|dont|sur|pour|quand|il|ne|depuis|qui|selon)(?!\p{L})/u;
const sentence = /(?:\p{Ll}{2,}\s+){5,}\p{Ll}{2,}/u;
const capped = s => {
    const words = s.match(/\p{L}+/gu) ?? [];
    return words.filter(w => /^\p{Lu}/u.test(w)).length / Math.max(words.length, 1);
};

export function entry(s) {
    if (s.length < 60 || grammar.test(s) || /[。！？]/u.test(s)) return false;
    const citation = publication.test(s) || initial.test(s);
    if (!citation && !(year.test(s) && capped(s) > .35)) return false;
    if (letters(s) < 60 || (sentence.test(s) && !citation)) return false;
    return !/[.!?]\s+\p{Lu}\p{Ll}+\s+\p{Ll}+\s+\p{Ll}+\s+\p{Ll}+/u.test(s);
}

function narrative(s) {
    return letters(s) > 70 && capped(s) < .4 && !publication.test(s) && !initial.test(s);
}

// 邻段不经翻译调度或短句 NN，复用原模型的长段分类器。只返回局部语种证据。
export function reader(data, options) {
    const models = {
        latin: classifier(data.latin), lookup: lexicon(data.technical),
        profile: vocabulary(data.vocabulary), nonLatin: nonLatin(data.sparse),
    };
    return text => refine(text, classify(text, models, options), models, options).lang;
}

export function contextual(input, decision, read, mode) {
    const {text, to, neighbors, slots, hints, sources} = input;
    if (!neighbors?.length || sources?.length || slots?.length || hints?.length || input.page || input.local) return decision;
    if (decision.ranges.length && (decision.ranges.length !== 1 ||
        decision.ranges[0][0] !== 0 || decision.ranges[0][1] !== text.length)) return decision;
    if (!entry(text) || !neighbors.some(narrative)) return decision;
    const two = neighbors.length === 2;
    if (!two && (mode === 'agree' || mode === 'pair')) return decision;
    // 最近的段落可能是另一条书目。优先使用完整首段，避免书目互相确认。
    let lang;
    if (mode === 'lead' && narrative(neighbors[0])) {
        lang = read(neighbors[0]);
        if (two && narrative(neighbors[1])) {
            const next = read(neighbors[1]);
            if (next && next !== lang) lang = undefined;
        }
    } else {
        lang = read(neighbors.join(' '));
    }
    if (mode === 'agree' && !neighbors.every(s => read(s) === lang)) return decision;
    if (lang === to && !two) return decision;
    const send = lang !== to;
    if (send === Boolean(decision.ranges.length)) return decision;
    return {...decision, ranges: send ? [[0, text.length]] : []};
}
