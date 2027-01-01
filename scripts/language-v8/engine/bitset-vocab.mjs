// 65536-bit 位图词表查询（Uint32Array(2048)，零字符串拼接、零 Set 分配）
// 严格对齐 #11 契约：按空格(32)和撇号(39)分词，word/frequent/trigram 全部使用 SEED_CHAR (2166136261)。
import { FNV_OFFSET, FNV_PRIME, mixHash, hashString } from './hash.mjs';

export const BITSET_BITS = 65536;
export const BITSET_MASK = 65535;
export const BITSET_WORDS = 2048; // 65536 / 32
export const BITSET_BYTES = 8192; // 2048 * 4

/** 复用查询结果容器 */
export function createVocabResult() {
    return {
        words: 0,
        grams: 0,
        frequent: undefined,
        wordCount: 0,
        gramCount: 0,
    };
}

/** 位图单点查询 */
export function hasBit(bits, id) {
    return ((bits[id >>> 5] >>> (id & 31)) & 1) !== 0;
}

/** 从词/3-gram 字符串集合构建 65536-bit 位图（供测试与工具使用） */
export function buildBitset(terms) {
    const bits = new Uint32Array(BITSET_WORDS);
    for (const term of terms) {
        const id = mixHash(hashString(term, FNV_OFFSET)) & BITSET_MASK;
        bits[id >>> 5] |= 1 << (id & 31);
    }
    return bits;
}

/**
 * 在规范化码点缓冲上零分配查询单词位图、高频词位图与 3-gram 位图。
 * 按空格 (32) 与撇号 (39) 分词；若无 freqBits 则 out.frequent 置 undefined。
 */
export function queryBitsetBuffer(buf, len, wordBits, trigramBits, out = createVocabResult(), freqBits = null) {
    let wHits = 0, wTotal = 0, fHits = 0, gHits = 0, gTotal = 0;
    let i = 0;
    while (i < len) {
        while (i < len && (buf[i] === 32 || buf[i] === 39)) i++;
        if (i >= len) break;
        const wStart = i;
        let wh = FNV_OFFSET;
        while (i < len && buf[i] !== 32 && buf[i] !== 39) {
            wh = Math.imul(wh ^ buf[i], FNV_PRIME);
            i++;
        }
        const wLen = i - wStart;
        if (wLen <= 0) continue;
        const wid = mixHash(wh) & BITSET_MASK;
        if (wordBits && ((wordBits[wid >>> 5] >>> (wid & 31)) & 1)) wHits++;
        if (freqBits && ((freqBits[wid >>> 5] >>> (wid & 31)) & 1)) fHits++;
        wTotal++;

        // 对 ' ' + word + ' ' 计算所有 3-gram（零字符串拼接）
        if (trigramBits) {
            for (let k = -1; k <= wLen - 2; k++) {
                const c0 = k < 0 ? 32 : buf[wStart + k];
                const c1 = buf[wStart + k + 1];
                const c2 = k + 2 >= wLen ? 32 : buf[wStart + k + 2];
                let gh = Math.imul(FNV_OFFSET ^ c0, FNV_PRIME);
                gh = Math.imul(gh ^ c1, FNV_PRIME);
                gh = Math.imul(gh ^ c2, FNV_PRIME);
                const gid = mixHash(gh) & BITSET_MASK;
                if ((trigramBits[gid >>> 5] >>> (gid & 31)) & 1) gHits++;
                gTotal++;
            }
        }
    }
    out.wordCount = wTotal;
    out.gramCount = gTotal;
    out.words = wTotal ? wHits / wTotal : 0;
    out.grams = gTotal ? gHits / gTotal : 0;
    out.frequent = freqBits ? (wTotal ? fHits / wTotal : 0) : undefined;
    return out;
}

/**
 * #11 契约接口：queryBitset(scan, lang, model, out?) -> { words, grams, frequent, wordCount, gramCount } | null
 */
export function queryBitset(scan, lang, model, out = createVocabResult()) {
    const bitsets = model && model.bitsets ? model.bitsets : model;
    const entry = bitsets && bitsets[lang];
    if (!entry || (!entry.word && !entry.trigram && !entry.frequent)) {
        return null;
    }
    const isCyr = lang === 'ru' || lang === 'uk';
    const buf = isCyr ? scan.cyrBuf : scan.latBuf;
    const len = isCyr ? scan.cyrBufLen : scan.latBufLen;
    return queryBitsetBuffer(buf, len, entry.word, entry.trigram, out, entry.frequent ?? null);
}
