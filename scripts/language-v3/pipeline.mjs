import { readFileSync } from 'node:fs';
import { partitions } from '../language/v2/search/model.mjs';
import { sendParagraph } from '../language/v2/paragraph.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';
import { create as nonLatin } from './search/nonlatin-final.mjs';
import { create as cyrillic } from './search/cyr-lexical.mjs';
import { classifier, latin } from './latin.mjs';
import { lexicon } from './lexicon.mjs';
import { classify } from './evidence.mjs';
import { boundaries } from './boundaries.mjs';
import { calibrator } from './calibrate.mjs';

export const defaults = {weight: .6, bias: -.4, support: 1.4, coverage: .45, target: 0, source: 2, compact: true};

export function resources(options) {
    const root = '.agents/out/language-v3/';
    return {
        latin: readFileSync(root + 'latin.bin'),
        lexicon: readFileSync(root + (options.compact ? 'compact' : 'lexicon') + '.bin'),
        nonLatin: readFileSync(root + 'search/nonlatin-fused.bin'),
        ...(options.compact && {cyrillic: readFileSync(root + 'search/cyr-lexical.bin')}),
        ...(options.route > 0 && {calibration: readFileSync(root + 'calibration.bin')}),
        vocabulary: readFileSync('.agents/out/language-v2/vocabulary.bin'),
    };
}

export function load(data) {
    return {latin: classifier(data.latin), lookup: lexicon(data.lexicon),
        nonLatin: nonLatin(data.nonLatin), correct: data.cyrillic && cyrillic(data.cyrillic),
        review: data.calibration && calibrator(data.calibration), profile: vocabulary(data.vocabulary)};
}

export function send(result, input, options) {
    const {lang, margin, length, scores} = result;
    const {to, sources = []} = input;
    if (!length) return false;
    if (length >= 60 || !lang) return sendParagraph(result, input);
    if (scores) {
        if (!sources.length) return lang !== to || margin < options.target;
        const first = Math.max(...scores);
        return sources.some(source => source !== to && scores[latin.indexOf(source)] >= first - options.source);
    }
    if (lang === to) return margin <= .1;
    return !sources.length || sources.includes(lang) || margin <= .3;
}

export function compose(models, options) {
    const infer = text => classify(text, models, options);
    return {
        predict(input) {
            const {text, slots = [], hints = []} = input;
            const cuts = options.explicit && !slots.length && !hints.length ?
                [0, text.length] : options.raw ? partitions(text, hints, slots) : boundaries(input, infer);
            const ranges = [];
            let nn = 0;
            for (let i = 1; i < cuts.length; i++) {
                const start = cuts[i - 1], end = cuts[i];
                const part = text.slice(start, end);
                let result = infer(part);
                if (result.length < 60 && result.scores && result.margin < options.route) {
                    result = models.review(part, models, result, options.factor);
                    nn++;
                }
                if (send(result, input, options)) ranges.push([start, end]);
            }
            return {ranges, nn};
        },
    };
}

export function create(_api, options = {}) {
    const config = {...defaults, ...options};
    return compose(load(resources(config)), config);
}
