import { candidates as previous, create as base, review } from '../language-v5/pipeline.mjs';
import { classify } from '../language-v4/nonlatin.mjs';
import { body, letters } from '../language-v3/evidence.mjs';

export { resources } from '../language-v5/pipeline.mjs';

const connective = previous.connective;
const structure = {...connective, structure: true};
const typography = {...structure, typography: true};
export const candidates = {typography, structure, connective};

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
        return publication(text, sent, script, options.typography);
    }
    return {predict(input) {
        const result = original.predict(input);
        return input.to === 'ru' ? review(input, result, audit) : result;
    }};
}
