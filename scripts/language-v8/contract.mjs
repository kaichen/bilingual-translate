// scripts/language-v8 跨模块共享契约常量（与训练端 Python 及推理/决策端 JS 保持严格一致）。

export const MAGIC = 'BTV8';
export const VERSION = 1;
export const HEADER_BYTES = 256;
export const MAX_TOTAL_BYTES = 256 * 1024; // 262,144 B
export const DEFAULT_MAX_CHARS = 160;

// FNV-1a 32-bit 常量
export const FNV_PRIME = 16777619;
export const SEED_CHAR = 2166136261;
export const SEED_WORD = 2246822519;

// 专家语言索引（严格字系隔离）
export const ALL_LANGS = Object.freeze([
    'zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk',
]);
export const LATIN_LANGS = Object.freeze(['en', 'fr', 'de', 'es', 'it', 'pt']);
export const CYR_LANGS = Object.freeze(['ru', 'uk']);
export const HAN_LANGS = Object.freeze(['zh-Hans', 'ja']);
export const BITSET_LANGS = Object.freeze(['en', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'uk']);

export const BITSET_KIND = Object.freeze({
    WORD: 0,
    TRIGRAM: 1,
    FREQUENT: 2,
});

export const BITSET_BITS = 65536;
export const BITSET_WORDS = 2048; // Uint32Array(2048)
export const BITSET_BYTES = 8192;

export const DEFAULT_WEIGHT_PATH = '.agents/out/language-v8/v8.bin';
export const DEFAULT_CALIBRATED_PATH = 'scripts/language-v8/decision/calibrated.json';

export function fnvStep(h, cp) {
    return Math.imul(h ^ cp, FNV_PRIME) >>> 0;
}

export function fnvMix(h) {
    return (h ^ (h >>> 16)) >>> 0;
}
