// 复核只使用本片段原文。不能更改切分、引用边界或用户配置。
import { body, letters, scripts } from '../language-v3/evidence.mjs';
import { scoreLatin } from '../language-v3/lexicon.mjs';

const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

function eastAsian(text, original, result, n, han) {
    if (result.possible === 'zh-Hans' && (/\d/u.test(text) || /[：:][《“]/u.test(original))) return 'zh-Hans';
    if (result.lang === 'zh-Hans' && han > 3 && !/[的这這个個]/u.test(text) &&
        /および|による|における|または|について|とともに|およそ|などの|により|のため|となる|にて/u.test(text)) return 'ja';
    // 正文中的外语书名不直接决定正文语言。
    if (result.lang === 'ja' && 2 * han > n && /[的这這个個]|\d年/u.test(text) &&
        text.includes('《') && kana.test(text) && !kana.test(text.replace(/《[^》]*》/gu, ' '))) return 'zh-Hans';
}

function russian(text, models, cyr) {
    if (/[æăĕçö]|[Сс]\.\s*\d+\b|\b\d+\s+[сС]\.(?:\s|$)|(?=\p{Script=Cyrillic})[^а-яё]/iu.test(text)) return;
    const clean = text.replace(/[^а-яё]+/giu, ' ');
    const {words, grams} = models.profile(clean, 'ru');
    if (grams <= .42 || !(words || grams > .5)) return;
    if (models.nonLatin(clean).signed > .15 * Math.sqrt(cyr)) return 'ru';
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
    if (!names && !symbol) return;
    const {lang, coverage, margin} = score(text);
    if (!valid(lang)) return;
    const strength = margin / Math.sqrt(n);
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

export function refine(original, result, models, options) {
    const text = body(original), n = text === original ? result.length : letters(text);
    const {han, cyr, lat} = scripts(text);
    let lang;
    if (han) lang = eastAsian(text, original, result, n, han);
    if (!lang && !result.lang && cyr > .95 * n) lang = russian(text, models, cyr);
    if (!lang && lat > .93 * n) lang = latin(text, original, result, models, options, n);
    return lang ? {lang} : result;
}
