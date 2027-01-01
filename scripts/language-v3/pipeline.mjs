import { readFileSync } from 'node:fs';
import { partitions } from '../language/v2/search/model.mjs';
import { sendParagraph } from '../language/v2/paragraph.mjs';
import { vocabulary } from '../language/v2/vocabulary.mjs';
import { create as nonLatin } from './search/nonlatin-final.mjs';
import { create as cyrillic } from './search/cyr-lexical.mjs';
import { create as sharedScript } from './search/cyr-short.mjs';
import { classifier, latin } from './latin.mjs';
import { lexicon, supportsTarget } from './lexicon.mjs';
import { classify } from './evidence.mjs';
import { boundaries } from './boundaries.mjs';
import { calibrator } from './calibrate.mjs';
import { identifier, supported } from './identifiers.mjs';

export const defaults = {weight: .6, bias: -.4, support: 1.4, coverage: .45, target: 0, source: 2, compact: true};

export function resources(options) {
    const root = '.agents/out/language-v3/';
    const table = options.priority ?? (options.compact ? 'compact' : 'lexicon');
    const review = options.priority ? table + '-nn' : 'calibration';
    return {
        latin: readFileSync(root + 'latin.bin'),
        [table]: readFileSync(root + table + '.bin'),
        nonLatin: readFileSync(root + 'search/nonlatin-fused.bin'),
        ...(options.cyrBias !== undefined ? {sharedScript: readFileSync(root + 'search/cyr-short.bin')} :
            options.compact && {cyrillic: readFileSync(root + 'search/cyr-lexical.bin')}),
        ...(options.route > 0 && {[review]: readFileSync(root + review + '.bin')}),
        ...(options.codes && {identifiers: readFileSync(root + 'identifiers.bin')}),
        vocabulary: readFileSync('.agents/out/language-v2/vocabulary.bin'),
    };
}

export function load(data) {
    const table = data.lexicon ?? data.compact ?? data.media ?? data.technical;
    const review = data.calibration ?? data['media-nn'] ?? data['technical-nn'];
    return {latin: classifier(data.latin), lookup: lexicon(table),
        nonLatin: nonLatin(data.nonLatin),
        correct: data.sharedScript ? sharedScript(data.sharedScript) : data.cyrillic && cyrillic(data.cyrillic),
        review: review && calibrator(review), profile: vocabulary(data.vocabulary),
        codes: data.identifiers && supported(data.identifiers)};
}

export function send(result, input, options) {
    const {lang, margin, length, scores} = result;
    const {to, sources = []} = input;
    if (!length) return false;
    if (length >= 60 || !lang) return sendParagraph(result, input);
    if (scores) {
        const first = Math.max(...scores);
        // 同语证据相近时可以保留原文。显式来源单独比较，避免无关备选拖累判断。
        if (!sources.length) {
            if (lang === to) return margin < options.target;
            const target = latin.indexOf(to);
            return target < 0 || scores[target] < first - (options.tie ?? 0);
        }
        if (lang === to && margin > (options.same ?? Infinity)) return false;
        return sources.some(source => source !== to && scores[latin.indexOf(source)] >= first - options.source);
    }
    const other = {'zh-Hans': 'ja', ja: 'zh-Hans', uk: 'ru', ru: 'uk'}[lang];
    if (sources.length && !sources.includes(lang) && sources.includes(other) && options.shared) return margin <= options.shared;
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
                if (models.codes && identifier(part) && !(result.known && result.margin >= (options.wordMargin ?? Infinity))) {
                    const {sources = [], to} = input;
                    if (!models.codes.has(to) && (!sources.length || sources.some(l => models.codes.has(l)))) {
                        ranges.push([start, end]);
                    }
                    continue;
                }
                if (result.length < 60 && result.scores && result.margin < options.route) {
                    result = models.review(part, models, result, options.factor);
                    nn++;
                }
                if (options.unseen && result.scores && result.length < 60 && !result.known) {
                    const {scores} = result;
                    scores[0] += options.unseen;
                    const [a, b] = scores.slice().sort().reverse();
                    result = {...result, lang: latin[scores.indexOf(a)], margin: a - b};
                }
                if (options.terms && result.scores && result.length < 60 && result.margin < options.terms) {
                    const target = latin.indexOf(input.to);
                    if (result.lang !== input.to && target >= 0 &&
                        Math.max(...result.scores) - result.scores[target] <= options.terms &&
                        supportsTarget(part, models.lookup, target)) continue;
                    // 软件快捷键缩写有本地化变体。自动模式下不按低置信度的词干直接跳过。
                    if (result.lang === input.to && !input.sources?.length && / [(]?[A-Z]{2,3}[)]?$/u.test(part)) {
                        ranges.push([start, end]);
                        continue;
                    }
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
