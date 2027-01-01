import { readFileSync } from 'node:fs';
import { classifier, latin, words } from '../language-v3/latin.mjs';
import { lexicon } from '../language-v3/lexicon.mjs';
import { calibrator } from '../language-v3/calibrate.mjs';
import { supported } from '../language-v3/identifiers.mjs';
import { compose } from '../language-v3/pipeline.mjs';
import { variants } from '../language-v3/variants.mjs';
import { create as cyrillic } from '../language-v3/search/cyr-short.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';
import { classify, evidence, pairEvidence, tableSize } from './nonlatin.mjs';
import { classify as recognize, letters } from '../language-v3/evidence.mjs';
import { boundaries } from '../language-v3/boundaries.mjs';
import { sendParagraph } from '../language/v2/paragraph.mjs';
import { refine } from './paragraph.mjs';

const formulas = {...variants.regional, glyph: 6, labels: true, formulas: true};
const spacing = {...formulas, spacing: true};
const acronym = {...spacing, wordMargin: 3.5, acronym: true};
const headings = {...acronym, titleTie: 1.25};
const paragraphs = {...headings, paragraphs: true};
const citations = {...paragraphs, quotations: true};
const pairs = {...citations, pairs: true};
const interjections = {...pairs, interjections: true};
const single = {...interjections, single: .25};
const cues = {...single, extraContext: true};
const narrative = {...cues, narrative: true};
const annotated = {...narrative, annotations: true};
const imprints = {...annotated, imprints: true};
export const candidates = {
    sparse: {...variants.regional},
    glyph4: {...variants.regional, glyph: 4},
    glyph6: {...variants.regional, glyph: 6},
    labels: {...variants.regional, glyph: 6, labels: true},
    formulas, spacing, acronym, headings,
    // 开放组同分时优先通过真实浏览器的短书名回放。
    citations, paragraphs,
    interjections, pairs, single,
    imprints, annotated, narrative, cues,
};

// 书名和带引号的选项名仅影响识别输入。保留原始坐标，绝不跨 DOM 区间清理。
export function unquote(text) {
    if (!/["“«《]/u.test(text)) return text;
    const stripped = text.replace(/"[^"\n?!。？！]{2,80}"|“[^”\n?!。？！]{2,80}”|«[^»\n?!。？！]{2,80}»|《[^》\n]{1,80}》/gu, ' ');
    if (text === stripped || /["“«《]/u.test(stripped)) return text;
    const n = letters(stripped);
    const size = letters(text);
    if (size >= 60 || n * 2 < size) return text;
    if (text.includes('《') && (stripped.match(/\p{Script=Han}/gu) ?? []).length >= 4) return stripped;
    return n >= 12 ? stripped : text;
}

// 标题中的中西文间距和标点只提供小幅修正，日期与句子不计。
export function typography(text) {
    if (/[.。!?！？…]|\d{4}年/u.test(text) || (text.match(/\p{Script=Han}/gu) ?? []).length > 8) return 0;
    const tight = /[A-Za-z0-9]\p{Script=Han}|\p{Script=Han}[A-Za-z0-9]/u.test(text);
    const spaced = /[A-Za-z]\s\p{Script=Han}|\p{Script=Han}\s[A-Za-z]/u.test(text);
    return (tight ? -2 : spaced ? .75 : 0) - (/[（／、）]/u.test(text) ? 1.5 : 0);
}

// 品牌、规格或选项名可以比前后的本地文字更长。只对短标题或带标签的文案复核。
export function label(text, infer) {
    const result = infer(text);
    if (result.lang || !/\p{Script=Latin}/u.test(text)) return result;
    const native = text.replace(/\p{Script=Latin}+/gu, ' ');
    if (!/\p{L}.*\p{L}/u.test(native)) return result;
    if ((text.match(/\p{Script=Latin}+/gu) ?? []).length > 4 && !/^[^:：]{1,20}[:：]/u.test(text)) return result;
    return infer(native);
}

// 只保护没有独立 DOM 边界的完整标识符、句尾快捷键和公式。
export function attached(text) {
    if (text.length > 180 || text.includes('\n')) return false;
    if (/^[\p{Lu}\d._-]{3,}$/u.test(text) && text.includes('.')) return true;
    if (/\bi+\.\s*ii\./iu.test(text)) return true;
    const end = text.match(/[.?!。！？…]\s*(?:[（(]\s*[A-Za-z]\s*[）)]|(?:\p{L}{1,12}\s*\([^()\n]{1,22}\)|\p{L}+\/\p{L}+)\s*=[\p{L}\d\s\p{Sm}().*\/+-]+)\s*$/u);
    return !!end && !/[!?。！？]|\.\s/u.test(text.slice(0, end.index));
}

export function resources(options) {
    const get = (version, file) => readFileSync('.agents/out/language-v' + version + '/' + file + '.bin');
    return {
        latin: get(3, 'latin'), technical: get(3, 'technical'), 'technical-nn': get(3, 'technical-nn'),
        sharedScript: get(3, 'search/cyr-short'), vocabulary: get(2, 'vocabulary'), identifiers: get(3, 'identifiers'),
        sparse: get(4, 'sparse'), ...(options.glyph && {orthography: get(4, 'orthography')}),
        ...(options.pairs && {terms: get(4, 'terms')}),
    };
}

export function create(data, options) {
    const correct = cyrillic(data.sharedScript);
    if (options.glyph && data.orthography?.length !== tableSize) throw new Error('汉字频率表长度不符');
    const infer = classify(data.sparse);
    const terms = options.pairs && pairEvidence(data.terms);
    const models = {
        latin: classifier(data.latin), lookup: lexicon(data.technical),
        nonLatin: options.labels ? text => label(text, infer) : infer,
        review: calibrator(data['technical-nn']),
        profile: vocabulary(data.vocabulary), codes: supported(data.identifiers),
        correct(text, r, offset) {
            if (options.glyph && (r.lang === 'zh-Hans' || r.lang === 'ja') && Number.isFinite(r.signed)) {
                const word = options.interjections && text.match(/^\s*([\u4e00-\u9fff]{1,3})(?:…|\.{2,}|[！!])\s*$/u)?.[1];
                const signed = r.signed + options.glyph * evidence(word || text, data.orthography) +
                    (options.spacing ? typography(text) : 0) + (terms ? terms(text) : 0);
                return {...r, signed, margin: Math.abs(signed), lang: signed >= 0 ? 'zh-Hans' : 'ja'};
            }
            return correct(text, r, offset);
        },
    };
    if (!options.formulas) return compose(models, options);
    return partition(models, options);
}

export function partition(models, options) {
    const infer = text => recognize(text, models, options);
    const plain = compose(models, {...options, explicit: true});
    const title = compose(models, {...options, explicit: true, tie: options.titleTie ?? options.tie});
    const acronym = compose(models, {...options, explicit: true, terms: 0});
    // 只在单词上复核。初判有明显同语倾向，NN 翻转后几乎平局时保留初判。
    const singles = options.single && new Map(latin.map(to => [to, compose({
        ...models,
        review(text, all, raw, factor) {
            const revised = models.review(text, all, raw, factor);
            return raw.lang === to && raw.margin >= .5 && revised.lang !== to &&
                revised.margin < options.single ? raw : revised;
        },
    }, {...options, explicit: true})]));

    function policy(text, to, sources) {
        if (singles && singles.has(to) && words(text).length === 1) return singles.get(to);
        if (!options.acronym || sources.length || text.length > 65) return plain;
        const target = latin.indexOf(to);
        if (target < 0) return plain;
        // 末尾缩写不应覆盖有唯一强词汇证据的目标语。
        if (/ [(]?[A-Z]{2,3}[)]?$/u.test(text) && words(text).some(word => {
            const costs = models.lookup(word);
            return costs && costs[target] <= 10 && Uint8Array.from(costs).sort()[1] >= 72;
        })) return acronym;
        // 英文品牌名会抬高英语分数。多词标题允许非英语目标有略大的平局区间。
        if (options.titleTie && to !== 'en' && /\p{Lu}\p{Ll}/u.test(text) && words(text).length > 1) return title;
        return plain;
    }

    return {predict(input) {
        const {text, to, sources = []} = input;
        const cuts = !input.slots?.length && !input.hints?.length && attached(text)
            ? [0, text.length] : boundaries(input, infer);
        const ranges = [];
        let nn = 0;
        for (let i = 1; i < cuts.length; i++) {
            const a = cuts[i - 1], b = cuts[i], part = text.slice(a, b);
            const inputText = options.quotations ? unquote(part) : part;
            if (options.paragraphs && inputText.length >= 60 && letters(inputText) >= 60) {
                const refined = refine(inputText, infer(inputText), models, options);
                if (sendParagraph(refined, {to, sources})) ranges.push([a, b]);
                continue;
            }
            const result = policy(inputText, to, sources).predict({text: inputText, to, sources});
            if (result.ranges.length) ranges.push([a, b]);
            nn += result.nn;
        }
        return {ranges, nn};
    }};
}
