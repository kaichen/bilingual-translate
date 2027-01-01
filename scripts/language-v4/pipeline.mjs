import { readFileSync } from 'node:fs';
import { classifier } from '../language-v3/latin.mjs';
import { lexicon } from '../language-v3/lexicon.mjs';
import { calibrator } from '../language-v3/calibrate.mjs';
import { supported } from '../language-v3/identifiers.mjs';
import { compose } from '../language-v3/pipeline.mjs';
import { variants } from '../language-v3/variants.mjs';
import { create as cyrillic } from '../language-v3/search/cyr-short.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';
import { classify, evidence, tableSize } from './nonlatin.mjs';

export const candidates = {
    sparse: {...variants.regional},
    glyph4: {...variants.regional, glyph: 4},
    glyph6: {...variants.regional, glyph: 6},
    labels: {...variants.regional, glyph: 6, labels: true},
    formulas: {...variants.regional, glyph: 6, labels: true, formulas: true},
};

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
    };
}

export function create(data, options) {
    const correct = cyrillic(data.sharedScript);
    if (options.glyph && data.orthography?.length !== tableSize) throw new Error('汉字频率表长度不符');
    const infer = classify(data.sparse);
    const models = {
        latin: classifier(data.latin), lookup: lexicon(data.technical),
        nonLatin: options.labels ? text => label(text, infer) : infer,
        review: calibrator(data['technical-nn']),
        profile: vocabulary(data.vocabulary), codes: supported(data.identifiers),
        correct(text, r, offset) {
            if (options.glyph && (r.lang === 'zh-Hans' || r.lang === 'ja') && Number.isFinite(r.signed)) {
                const signed = r.signed + options.glyph * evidence(text, data.orthography);
                return {...r, signed, margin: Math.abs(signed), lang: signed >= 0 ? 'zh-Hans' : 'ja'};
            }
            return correct(text, r, offset);
        },
    };
    const model = compose(models, options);
    if (!options.formulas) return model;
    const single = compose(models, {...options, explicit: true});
    return {predict(input) {
        if (!input.slots?.length && !input.hints?.length && attached(input.text)) return single.predict(input);
        return model.predict(input);
    }};
}
