import { defaults } from './pipeline.mjs';

// 仅开发时横向比较。固定实际参数，冻结后不允许从盲测结果重新选型。
const neural = {route: 3.5, factor: 1};
const close = {source: 3.5, shared: 1, unseen: 1, tie: .75, same: 1};
const named = {...defaults, ...neural, ...close, codes: true, names: true, wordMargin: 8};
const frozenB = {...named, terms: 3.5, factor: .6};
const paragraphs = {...frozenB, context: true, references: true, classical: true};
export const variants = {
    plain: {...defaults},
    review: {...defaults, ...neural},
    soft: {...defaults, ...neural, factor: .6},
    tied: {...defaults, ...neural, ...close},
    'tied-soft': {...defaults, ...neural, ...close, factor: .6, shared: 1.8},
    codes: {...defaults, ...neural, ...close, codes: true},
    'codes-soft': {...defaults, ...neural, ...close, factor: .6, shared: 1.8, codes: true},
    names: named,
    'names-soft': {...named, factor: .6, shared: 1.8},
    terms: {...named, terms: 3.5},
    'terms-soft': frozenB,
    context: {...frozenB, context: true},
    references: {...frozenB, context: true, references: true},
    classical: paragraphs,
    narrow: {...paragraphs, cyrBias: .5},
    'narrow-high': {...paragraphs, cyrBias: .75},
    media: {...paragraphs, cyrBias: .75, priority: 'media'},
    technical: {...paragraphs, cyrBias: .75, priority: 'technical'},
    regional: {...paragraphs, cyrBias: .75, priority: 'technical', regional: true},
};
