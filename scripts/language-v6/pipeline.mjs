import { candidates as previous, create as base, review } from '../language-v5/pipeline.mjs';
import { classify } from '../language-v4/nonlatin.mjs';
import { body, letters, scripts } from '../language-v3/evidence.mjs';

export { resources } from '../language-v5/pipeline.mjs';

const connective = previous.connective;
const structure = {...connective, structure: true};
const typography = {...structure, typography: true};
const authors = {...typography, authors: true};
const fields = {...authors, fields: true};
const editions = {...fields, editions: true};
export const finalists = {editions, fields, authors};
export const candidates = {...finalists, typography, structure, connective};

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

// 表格属性常反复使用英语键名。至少两处赋值且占三分之一字母时，不能据此跳过整行。
export function formatting(text) {
    if (!text.includes('|') || !text.includes('=')) return false;
    const fields = text.match(/\|\s*[a-z][\w.-]*\s*=\s*(?:[a-z0-9_.-]+|"[^"]{0,64}"|'[^']{0,64}')(?=[\s|]|$)/giu);
    return !!fields && fields.length >= 2 && 3 * letters(fields.join('')) >= letters(text);
}

// 复核跨语言题名的编排。正文里的完整英语句子优先于书名或版次。
export function edition(text) {
    if (!/[éÉ『：]/u.test(text) ||
        /\b(?:was|is|are|were|they|have|this|that|which|whose|our|been|will|would|has|should|can|could)\b/iu.test(text)) return;
    if (/(?<!\p{L})[Éé]ds?\./u.test(text) && /\b(?:1[5-9]|20)\d\d\b/u.test(text) &&
        /(?<!\p{L})(?:les|des|une|de la|et(?! al\b)|par|du|traduit|préface)(?!\p{L})/u.test(text)) return 'fr';
    const ja = /『[^』]+』/u.test(text) && /[・、]/u.test(text);
    if (!ja && !/^\s*\p{Script=Han}{2,6}：[“「『《]/u.test(text)) return;
    const part = body(text);
    if (scripts(part).lat > .75 * letters(part)) return ja ? 'ja' : 'zh-Hans';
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
        if (to === 'ru') return publication(text, sent, script, options.typography);
        if (!sent && options.fields && to === 'en' && formatting(text)) return true;
        if (options.editions) {
            const lang = edition(text);
            if (lang && (lang === to || to === 'en')) return lang !== to;
        }
        return sent || (Object.hasOwn(grammar, to) && authorList(text, to));
    }
    return {predict(input) {
        const result = original.predict(input);
        if (options.fields && (input.local || input.page)) return result;
        if (input.to === 'ru' || (options.authors && Object.hasOwn(grammar, input.to)) ||
            (options.editions && (input.to === 'ja' || input.to === 'zh-Hans'))) {
            return review(input, result, audit);
        }
        return result;
    }};
}
