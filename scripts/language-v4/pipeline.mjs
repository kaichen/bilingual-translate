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
};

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
    return compose({
        latin: classifier(data.latin), lookup: lexicon(data.technical),
        nonLatin: classify(data.sparse), review: calibrator(data['technical-nn']),
        profile: vocabulary(data.vocabulary), codes: supported(data.identifiers),
        correct(text, r, offset) {
            if (options.glyph && (r.lang === 'zh-Hans' || r.lang === 'ja') && Number.isFinite(r.signed)) {
                const signed = r.signed + options.glyph * evidence(text, data.orthography);
                return {...r, signed, margin: Math.abs(signed), lang: signed >= 0 ? 'zh-Hans' : 'ja'};
            }
            return correct(text, r, offset);
        },
    }, options);
}
