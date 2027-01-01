// 只改变识别输入。原始字符串和所有区间始终保留 UTF-16 坐标。
import { scoreLatin } from './lexicon.mjs';

const count = (text, re) => (text.match(re) ?? []).length;
export const letters = text => count(text, /\p{L}/gu);

export function body(text) {
    if (text.length < 60) return text;
    const stripped = text.replace(/\([^()]+\)|（[^（）]+）|«[^»]+»|「[^」]+」|“[^”]+”/gu, ' ');
    return text !== stripped && letters(stripped) >= Math.min(55, .55 * letters(text)) ? stripped : text;
}

export function scripts(text) {
    const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    const han = count(text, /\p{Script=Han}/gu);
    const hangul = count(text, /\p{Script=Hangul}/gu);
    const cyr = count(text, /\p{Script=Cyrillic}/gu);
    const lat = count(text, /\p{Script=Latin}/gu);
    return {kana, han, hangul, cyr, lat};
}

export function classify(input, models, options) {
    const length = letters(input);
    const long = length >= 60;
    const text = long ? body(input) : input;
    const n = text === input ? length : letters(text);
    if (!n) return {length};
    const {kana, han, hangul, cyr, lat} = scripts(text);
    const strong = lang => ({length, lang, margin: 64});
    if (hangul > kana && hangul * 12 >= n) return strong('ko');
    if (kana && kana * 18 >= n && (kana * 5 >= han || count(text, /\p{Script=Hiragana}/gu) * 36 >= n)) return strong('ja');
    if (long && kana >= 2 && /[のをでがに]/u.test(text) && !/[的这這個與]/u.test(text)) return strong('ja');
    if (!long && han + kana + hangul + cyr) {
        let result = models.nonLatin(text);
        if (!result.lang) {
            // 标题中的技术缩写和品牌词不改变送译区间。
            const clean = text.replace(/\b[A-Z][A-Z0-9._+-]+\b/gu, ' ');
            if (clean !== text) result = models.nonLatin(clean);
            if (options.names && !result.lang && han + kana + hangul + cyr >= 2 &&
                (clean.match(/\p{Script=Latin}+/gu) ?? []).length === 1) {
                result = models.nonLatin(clean.replace(/\p{Script=Latin}+/gu, ' '));
            }
        }
        if (result.lang) return {...(models.correct ? models.correct(text, result) : result), length};
    }
    if (han + kana + hangul >= .12 * n) {
        if (kana >= 2 && kana * 5 >= han) return strong('ja');
        if (hangul > han) return strong('ko');
        if (long && /[嘅咗嚟啲咁唔佢冇喺哋嗰嘢俾睇乜嗮𠵱]/u.test(text)) return {length};
        if (long && lat < .1 * n && !/[的这這个個了们們该区与还达并从对时现为将]/u.test(text) &&
            /[曰矣焉兮遂乃蓋昔朕之其者也於而]/u.test(text)) return {length, possible: 'zh-Hans'};
        return strong('zh-Hans');
    }
    if (cyr >= n * .25) {
        if (/[їєіґ]/iu.test(text)) return strong('uk');
        const extra = count(text, /(?=\p{Script=Cyrillic})[^а-яё]/giu);
        if (extra > Math.max(2, cyr * .04)) return {length};
        const guess = models.nonLatin(text.replace(/[^а-яё]/giu, ' '));
        if (guess.lang !== 'ru' || !long) return {...guess, length};
        const {words, frequent, grams} = models.profile(text.replace(/[^\p{Script=Cyrillic}]+/gu, ' '), 'ru');
        const d = guess.margin / Math.sqrt(cyr);
        // 俄语变格会拉低整词覆盖。字符组合足够密集时仍可识别，另筛含异语特有字母的文本。
        const clear = d > .5 && extra < 2 && !/[æăĕçö]/iu.test(text) &&
            ((grams > .62 && d > 1 && !extra) || (grams > .51 && d > 1.2 && words > .07) ||
                (grams > .37 && words + grams > .55 && frequent > 0));
        if (clear) return {...guess, length};
        // 未确认的西里尔文本，仅凭字形不足以匹配用户指定的俄语原文。
        return {length, possible: grams > .4 && words > .1 && d > .35 ? 'ru' : undefined};
    }
    if (lat < .75 * n) return {length};
    const result = scoreLatin(text, models.latin, models.lookup, options.weight, options.bias);
    const {lang, margin, coverage} = result;
    if (!long || !['en', 'fr'].includes(lang)) return {...result, length};
    // 论文条目可能沿用外文题名。作者、年份、页码齐全时，单凭题名无法确认来源语言。
    const reference = /\b(?:1[5-9]|20)\d{2}[a-z]?\b/u.test(input) &&
        /\p{Lu}[\p{L}-]+,\s+\p{Lu}\.|\b\p{Lu}\.\s|\bet al[. ]/u.test(input) &&
        /\d+\s*[-–]\s*\d+|\bpp?\.\s*\d+/iu.test(input);
    if (reference) return {length};
    // 字符模型总会给出第一名。需有词汇覆盖和相邻字符的共同证据才能按同语跳过。
    const {words, frequent, grams} = models.profile(text, lang);
    const score = .15 * margin / Math.sqrt(n) + grams + .5 * words + .45 * frequent + .7 * coverage;
    const established = (coverage >= .55 && grams >= .64 && words > .2) ||
        (coverage >= .32 && grams >= .68 && words >= .4 && frequent >= .23 && margin > 1.7 * Math.sqrt(n));
    const supported = coverage >= options.coverage || (coverage >= .4 && margin > 1.7 * Math.sqrt(n));
    if (established || (score >= options.support && supported && grams >= .55)) return {...result, length};
    return {length, possible: score >= 1.2 ? lang : undefined};
}
