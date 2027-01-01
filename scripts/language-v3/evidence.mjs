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

const runningText = /\b\p{Ll}+(?:\s+\p{Ll}+){5}/u;

// 书目可能保留原语言题名。识别题名前的本地标题和末尾的独立注记，避免按题名字数覆盖它们。
function context(text, models) {
    if (runningText.test(text)) return;
    if (/^\s*(?:\d{1,4}\s*)?\p{Script=Han}+[：:]/u.test(text) &&
        count(text, /\p{Script=Han}/gu) >= 2) {
        return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja' : 'zh-Hans';
    }
    const tail = text.slice(-160).match(/\p{Script=Cyrillic}+(?:\P{L}+\p{Script=Cyrillic}+)+\P{L}*$/u)?.[0];
    if (tail && letters(tail) >= 8) return models.nonLatin(tail).lang;
}

function citationStyle(text, {coverage}, grams, original) {
    const tokens = text.match(/\p{Script=Latin}+/gu) ?? [];
    const titles = tokens.filter(token => /^\p{Lu}/u.test(token)).length / tokens.length;
    const prose = runningText.test(text);
    if (original) return !(prose && titles < .4 && grams > .66 && coverage >= .65 && !/\bpp?\.\s*\d+/iu.test(text));
    if (titles < .5 || prose) return false;
    const reference = /\b(?:isbn|doi|issn|oclc|pmid|vol|pp)\b/iu.test(text) && count(text, /\d/gu) >= 6;
    const foreign = count(text, /[^\p{Script=Latin}\P{L}]/gu);
    return reference || (foreign >= 3 && foreign > .02 * text.length);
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
        if (result.lang) return {...(models.correct ? models.correct(text, result, options.cyrBias) : result), length};
    }
    if (han + kana + hangul >= .12 * n) {
        if (kana >= 2 && kana * 5 >= han) return strong('ja');
        if (hangul > han) return strong('ko');
        if (long && /[嘅咗嚟啲咁唔佢冇喺哋嗰嘢俾睇乜嗮𠵱]/u.test(text)) return {length};
        if (long && lat < .1 * n && !/[的这這个個了们們该区与还达并从对时现为将]/u.test(text) &&
            /[曰矣焉兮遂乃蓋昔朕之其者也於而]/u.test(text)) return {length, possible: 'zh-Hans'};
        if (options.classical && long) {
            const classical = count(text, /[之其者也於而乃曰矣焉兮遂蓋昔朕]/gu);
            const modern = count(text, /[的了是在有和与與们們这這为為将將时時现現]/gu);
            if (classical >= 6 && classical > modern) return {length, possible: 'zh-Hans'};
        }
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
        // 俄语书目中出现页码而词汇覆盖不足时，保留未知回退。
        if (options.regional && words + grams < .75 && /[Сс]\.\s*\d+\b|\b\d+\s+[сС]\.(?:\s|$)/u.test(text)) {
            return {length};
        }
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
    const dated = /\b(?:1[5-9]|20)\d{2}[a-z]?\b/u.test(input);
    if (options.context && dated) {
        const owner = context(input, models);
        if (owner) return strong(owner);
    }
    const reference = dated &&
        /\p{Lu}[\p{L}-]+,\s+\p{Lu}\.|\b\p{Lu}\.\s|\bet al[. ]/u.test(input) &&
        /\d+\s*[-–]\s*\d+|\bpp?\.\s*\d+/iu.test(input);
    // 字符模型总会给出第一名。需有词汇覆盖和相邻字符的共同证据才能按同语跳过。
    const {words, frequent, grams} = models.profile(text, lang);
    const uncertain = options.references && dated ? citationStyle(input, result, grams, reference) : reference;
    if (uncertain) return {length};
    if (options.regional) {
        // 本地数字、句号或边缘的异字系注记可能只占几个字符。全角西文数字先归一化。
        const local = /[^\d\P{Nd}]|[।॥។]/u;
        const other = /[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\P{L}]/u;
        const edges = input.match(/^\P{L}*\p{L}|\p{L}\P{L}*$/gu) ?? [];
        const dialect = lang === 'fr' && coverage < .6 && margin < 2 * Math.sqrt(n) && count(text, /[êôâûî]/giu) >= 3;
        if (dialect || local.test(input.normalize('NFKC')) || edges.some(s => other.test(s))) return {length};
    }
    const score = .15 * margin / Math.sqrt(n) + grams + .5 * words + .45 * frequent + .7 * coverage;
    const established = (coverage >= .55 && grams >= .64 && words > .2) ||
        (coverage >= .32 && grams >= .68 && words >= .4 && frequent >= .23 && margin > 1.7 * Math.sqrt(n));
    const supported = coverage >= options.coverage || (coverage >= .4 && margin > 1.7 * Math.sqrt(n));
    if (established || (score >= options.support && supported && grams >= .55)) return {...result, length};
    return {length, possible: score >= 1.2 ? lang : undefined};
}
