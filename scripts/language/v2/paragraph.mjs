import { LANGS } from '../search/code.mjs';

function bibliography(text) {
    return /\b(?:1[5-9]|20)\d{2}[a-z]?\b/u.test(text) &&
        /\p{Lu}[\p{L}-]+,\s+\p{Lu}\b|\b\p{Lu}\.\s|\bet al[. ]/u.test(text);
}

// 区分可以据此跳过的语种和只足以支持原文列表的弱证据。分类本身不读用户偏好。
export function recognize(text, {lang, scores}, profile, checkReferences = true) {
    const letters = (text.match(/\p{L}/gu) ?? []).join('');
    const n = [...letters].length;
    const count = re => (letters.match(re) ?? []).length;
    const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    const han = count(/\p{Script=Han}/gu);
    const hangul = count(/\p{Script=Hangul}/gu);
    const cyr = count(/\p{Script=Cyrillic}/gu);
    if (!n) return {};
    if (hangul >= n * .15) return {lang: 'ko'};
    if (han + kana >= n * .22 || kana >= n * .12) {
        if (kana >= Math.max(2, han * .18) || (lang === 'ja' && kana >= 2)) return {lang: 'ja'};
        if (han >= n * .22) {
            // 共享汉字的粤语、古文等不宜仅凭字系跳过。允许混入外文书名与人名。
            if (/[嘅咗嚟啲咁唔佢冇喺哋嗰嘢俾睇乜嗮𠵱]/u.test(text)) return {};
            if (!/[的这這个個了们們该区与还达并从对时现为将]/u.test(text) &&
                /[曰矣焉兮遂乃蓋昔朕之其者也]/u.test(text)) return {possible: 'zh-Hans'};
            return {lang: 'zh-Hans'};
        }
    }
    const other = n - cyr - hangul - han - kana - count(/\p{Script=Latin}/gu);
    if (other >= n * .10 || !scores) return {};
    const [first, second] = Array.from(scores).sort((a, b) => b - a);
    const strength = first / Math.sqrt(n), gap = (first - second) / Math.sqrt(n);
    if (cyr >= n * .50) {
        if (lang === 'uk' || /[іїєґ]/iu.test(text)) return {lang: 'uk'};
        const extra = count(/(?=\p{Script=Cyrillic})[^а-яёА-ЯЁ]/gu);
        if (lang !== 'ru' || extra > 2) return {};
        const {words, grams, frequent} = profile(text, lang);
        if (extra < 2 && !/[æăĕç]/iu.test(text) && strength >= 1.9 && grams + words >= .56 &&
            grams >= .39 && frequent > 0) return {lang};
        return gap > .4 && grams > .31 ? {possible: lang} : {};
    }
    if (lang === 'en' || lang === 'fr') {
        const {words, frequent, grams} = profile(text, lang);
        const citation = checkReferences && words < .54 && bibliography(text);
        if (!citation && gap >= .48 && strength >= 1.25 && words + grams >= 1.05 &&
            grams >= .66 && frequent >= .14) return {lang};
        return gap > .35 && strength > 1 && words + grams > .76 ? {possible: lang} : {};
    }
    return ['de', 'es', 'pt', 'it'].includes(lang) ? {lang} : {};
}

export function sendParagraph({lang, possible}, {to, sources = []}) {
    if (lang) return lang !== to && (!sources.length || sources.includes(lang));
    // 自动模式放行未知语言。指定原文列表后，弱证据只允许匹配的候选进入。
    return !sources.length || sources.includes(possible) || sources.some(s => !LANGS.includes(s));
}
