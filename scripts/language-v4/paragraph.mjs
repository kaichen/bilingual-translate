// 复核只使用本片段原文。不能更改切分、引用边界或用户配置。
import { body, letters, scripts } from '../language-v3/evidence.mjs';
import { scoreLatin } from '../language-v3/lexicon.mjs';

const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

function eastAsian(text, original, result, n, han, context) {
    if (result.possible === 'zh-Hans' && (/\d/u.test(text) || /[：:][《“]/u.test(original))) return 'zh-Hans';
    if (context && result.possible === 'zh-Hans') {
        // 书目中间点与年份有时比人名、朝代等共享字样提供更多证据。
        if ((original.match(/・/gu) ?? []).length >= 5) return 'ja';
        if (/\d{3,4}年/u.test(original) || (!/[曰矣焉兮朕]/u.test(text) &&
            /這|該|擔任|當時|有關|他們|曾經|成為|最後|因此|開始|非常/u.test(text))) return 'zh-Hans';
    }
    if (result.lang === 'zh-Hans' && han > 3 && !/[的这這个個]/u.test(text) &&
        /および|による|における|または|について|とともに|およそ|などの|により|のため|となる|にて/u.test(text)) return 'ja';
    // 正文中的外语书名不直接决定正文语言。
    if (result.lang === 'ja' && 2 * han > n && /[的这這个個]|\d年/u.test(text) &&
        text.includes('《') && kana.test(text) && !kana.test(text.replace(/《[^》]*》/gu, ' '))) return 'zh-Hans';
}

function russian(text, models, cyr, context) {
    if (/[æăĕçö]|[Сс]\.\s*\d+\b|\b\d+\s+[сС]\.(?:\s|$)|(?=\p{Script=Cyrillic})[^а-яё]/iu.test(text)) return;
    const clean = text.replace(/[^а-яё]+/giu, ' ');
    const {words, grams} = models.profile(clean, 'ru');
    if (grams <= .38 || !(words || grams > .5)) return;
    const d = models.nonLatin(clean).signed / Math.sqrt(cyr);
    if ((grams > .42 && d > .15) || (context && d > .25)) return 'ru';
}

function latin(text, original, result, models, options, n) {
    const score = s => scoreLatin(s, models.latin, models.lookup, options.weight, options.bias);
    const valid = lang => lang === 'en' || lang === 'fr';
    if (result.lang) {
        // 括注覆盖过半，或首尾夹着外语标题。复核未剥离括注的上下文。
        if (valid(result.lang) || !(original.includes('"') || n * 2 < result.length)) return;
        const context = original.replace(/["“][^"”]+["”]/gu, ' ');
        if (context === text) return;
        const {lang, coverage, margin} = score(context);
        if (!valid(lang)) return;
        const strength = margin / Math.sqrt(letters(context));
        if (context !== original && coverage >= .45 && strength >= .4) return lang;
        if (n * 2 < result.length && coverage > .5 && strength > .25 &&
            models.profile(context, lang).grams > .68) return lang;
        return;
    }
    const names = valid(result.possible) && /[-,.:;]/u.test(text);
    const symbol = /^\p{L}\P{L}{1,4}/u.test(text);
    const narrative = options.narrative && valid(result.possible) && !/[.!?]\s*\p{Lu}\p{Ll}+\s+\p{Ll}+/u.test(original);
    if (!names && !symbol && !narrative) return;
    const {lang, coverage, margin} = score(text);
    if (!valid(lang)) return;
    const strength = margin / Math.sqrt(n);
    // 小写词承载语法，人名和地名可能来自多种语言。复核时不得改变原弱候选的方向。
    if (narrative && lang === result.possible && coverage > .35 && strength > .5) {
        const prose = (original.match(/(?<!\p{L})\p{Ll}+/gu) ?? []).join(' ');
        const length = letters(prose);
        if (length > 10) {
            const check = score(prose);
            if (check.lang === lang && check.coverage > .65 && check.margin > Math.sqrt(length)) return lang;
        }
    }
    // 纯拉丁专名列表。必须已被原判定列为弱候选。
    if (names && lang === result.possible && coverage > .35 && strength > .6 &&
        !/[^\p{Script=Latin}\P{L}]/u.test(text)) {
        const capitals = (text.match(/\b\p{Lu}/gu) ?? []).length;
        if (capitals >= 3 && capitals * 2 > text.match(/\p{Script=Latin}+/gu).length) return lang;
    }
    // 被解释的单个异文字符不能覆盖后文充分的词汇证据。
    if (symbol && coverage > .72 && strength > 1.5) {
        const {words, grams} = models.profile(text, lang);
        if (words > .5 && grams > .75) return lang;
    }
}

// 仅在有本地注记、书名标点或明确的字母证据时复核跨字系引用。
function annotations(original, text, result, {han, kana: syllables, cyr, lat}, n, models, imprints) {
    const dated = imprints && !result.lang && /\b(?:1[5-9]|20)\d{2}\b/u.test(original);
    // 跨语言书名只在出版年份、法语连接词、法式页码共同出现时按法语处理。
    if (dated && lat === n && /\b(?:et|dans|par)\b/iu.test(original) &&
        /\s:\s*\d+(?:\s*p\.|[–—-]\d+)/iu.test(original)) return 'fr';
    if (lat > .65 * n) {
        if (/^\s*\d{3,4}년/u.test(original)) return 'ko';
        if (han >= 2 && /^\s*\p{Script=Han}+[：:]/u.test(text) && !kana.test(original)) return 'zh-Hans';
        if ((/『[^』]+』|・.*、/u.test(original) || (/\d{4}年/u.test(original) && kana.test(original))) &&
            (original.match(/\p{Script=Han}/gu) ?? []).length >= 2) return 'ja';
        if (cyr >= 6 && cyr < .25 * n && !/(?=\p{Script=Cyrillic})[^а-яё]/iu.test(original) &&
            /^\s*\p{Script=Cyrillic}{4,}[^:]{0,20}:/u.test(text) && /\sи др\.\s*$/iu.test(text)) return 'ru';
    }
    if (result.possible === 'zh-Hans' && syllables && (text.match(/、/gu) ?? []).length >= 4) return 'ja';
    if (result.lang === 'ja' && han > n / 2 && /[语語]：/u.test(original) &&
        !kana.test(original.replace(/（[^）]+）|\([^)]*\)/gu, ''))) return 'zh-Hans';
    if (cyr > n * .8 && (!result.lang || result.lang === 'uk')) {
        // 独立罗马数字可能使用与乌克兰字母同形的 І。词中的字母仍有语种意义。
        const clean = text.replace(/(?<!\p{L})І(?!\p{L})/gu, ' ');
        if (/[їєіґ]/iu.test(clean)) return;
        const {words, grams, frequent} = models.profile(clean.replace(/[^\p{Script=Cyrillic}]+/gu, ' '), 'ru');
        const d = models.nonLatin(clean.replace(/[^а-яё]+/giu, ' ')).signed / Math.sqrt(cyr);
        // 双斜线区分文章与期刊。排版约定不能单独越过字系和语言证据。
        if (dated && cyr > n * .9 && d > 2 && grams > .33 && original.includes('//') &&
            (original.match(/\u00a0/gu) ?? []).length >= 2 && !/[æăĕçö]|(?=\p{Script=Cyrillic})[^а-яё]/iu.test(original)) return 'ru';
        if (result.lang === 'uk' && clean !== text && d > 1 && grams > .6) return 'ru';
        if (result.possible === 'ru' && d > 1.2 && grams > .61 && words > .3 && frequent > 0) return 'ru';
        if (!result.lang && words > .35 && grams > .32 && d > .5 &&
            !/[æăĕçö]|(?=\p{Script=Cyrillic})[^а-яё]/iu.test(original)) return 'ru';
    }
}

export function refine(original, result, models, options) {
    const text = body(original), n = text === original ? result.length : letters(text);
    const props = scripts(text);
    const {han, cyr, lat} = props;
    let lang;
    if (han) lang = eastAsian(text, original, result, n, han, options.extraContext);
    const required = options.extraContext ? .9 : .95;
    if (!lang && !result.lang && cyr > required * n) lang = russian(text, models, cyr, options.extraContext);
    if (!lang && lat > .93 * n) lang = latin(text, original, result, models, options, n);
    if (!lang && options.annotations) lang = annotations(original, text, result, props, n, models, options.imprints);
    return lang ? {lang} : result;
}
