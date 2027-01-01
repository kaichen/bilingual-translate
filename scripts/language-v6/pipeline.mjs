import { candidates as previous, create as base, review } from '../language-v5/pipeline.mjs';
import { classify } from '../language-v4/nonlatin.mjs';
import { body, letters } from '../language-v3/evidence.mjs';

export { resources } from '../language-v5/pipeline.mjs';

const connective = previous.connective;
const structure = {...connective, structure: true};
const typography = {...structure, typography: true};
const authors = {...typography, authors: true};
export const candidates = {authors, typography, structure, connective};

const grammar = {
    en: /\b(?:the|that|which|were|was|are|is|has|have|had|their|they|with|from|this|when|who|his|her|its|into|during|after|before)\b/u,
    fr: /\b(?:les|des|une|dans|pour|avec|est|sont|qui|que|ses|aux|son|sur|ont|leur|mais|entre|depuis|leurs|cette|ainsi|dont)\b/u,
};

// 作者缩写和专名列表无法证实题名的语种。普通词中有独立的语法证据时保持原判。
export function authorList(text, to) {
    const part = body(text);
    if (!/\p{Lu}[\p{L}-]+,\s*\p{Lu}\.|\b\p{Lu}\.\s/u.test(part)) return false;
    const tokens = part.match(/\p{Script=Latin}+/gu) ?? [];
    const caps = tokens.filter(word => /^\p{Lu}/u.test(word)).length;
    if (caps * 4 <= tokens.length * 3) return false;
    return !tokens.some(word => grammar[to].test(word));
}

// 书目可能直接沿用别的语种的题名。年号、期刊分隔符或页码与出版格式需共同出现。
export function publication(text, sent, script, restore) {
    if (!/\p{Script=Cyrillic}/u.test(text) || !/\b(?:1[5-9]|20)\d\d\b/u.test(text)) return sent;
    const bound = text.includes('\u00a0');
    const serial = /(?:^|\s)\/\/(?:\s|$)/u.test(text);
    const isbn = /\b(?:ISBN|ISSN|OCLC|DOI)\b/iu.test(text);
    if (!sent) {
        if (bound || /(?<!\p{L})(?:был[аио]?|является|это|котор[а-я]+|что|также|его|они|она)(?!\p{L})/iu.test(text)) return false;
        const pages = /[Сс]\.\s*\d+\b|\b\d+\s+[сС]\.(?:\s|$)/iu.test(text);
        return (serial && isbn) || ((serial || pages) && / [-–] /u.test(text) && !text.includes(' — '));
    }
    // 没有外文编号时，复核带不换行空格的俄文原句。标点本身不能决定跳过。
    if (!restore || !bound || isbn || /[æăĕçö]|(?=\p{Script=Cyrillic})[^а-яё]/iu.test(text)) return true;
    const prose = body(text);
    if (/[^\p{Script=Cyrillic}\P{L}]/u.test(prose)) return true;
    const n = letters(prose);
    const clean = prose.replace(/[^а-яё]+/giu, ' ');
    return !(n >= 60 && script(clean).signed > 1.2 * Math.sqrt(n));
}

export function create(data, options) {
    const original = base(data, options);
    if (!options.structure) return original;
    const script = classify(data.sparse);
    function audit(text, to, sent) {
        if (to !== 'ru') return sent || authorList(text, to);
        return publication(text, sent, script, options.typography);
    }
    return {predict(input) {
        const result = original.predict(input);
        if (input.to === 'ru' || (options.authors && Object.hasOwn(grammar, input.to))) {
            return review(input, result, audit);
        }
        return result;
    }};
}
