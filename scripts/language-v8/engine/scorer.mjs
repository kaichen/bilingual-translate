// 字系路由窄表打分器（严格对齐 #11 契约）
// Latin 6 寄存器展开、Cyrillic 1 寄存器、Han 1 寄存器。
// 稳态零堆分配：零临时数组、零 Float64Array 创建、词级 Max-Evidence 同趟提取。
import { FNV_OFFSET, WORD_OFFSET, FNV_PRIME } from './hash.mjs';
import { BITSET_BYTES, BITSET_WORDS } from './bitset-vocab.mjs';

export const V8_MAGIC = 0x38565442; // "BTV8" little-endian
export const V8_VERSION = 1;
export const V8_HEADER_BYTES = 256;
export const V8_MAX_TOTAL_BYTES = 262144; // 256 KiB

export const LATIN_LANGS = Object.freeze(['en', 'fr', 'de', 'es', 'it', 'pt']);
export const CYR_LANGS = Object.freeze(['ru', 'uk']);
export const HAN_LANGS = Object.freeze(['zh-Hans', 'ja']);
export const BITSET_LANG_BY_ID = Object.freeze(['en', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'uk']);

export const DEFAULT_MAX_CHARS = 160;
export const STRONG_WORD_GAP = 0.5;

/**
 * 解析 v8.bin 二进制权重包（zero-copy TypedArray 视图，对齐 #11 Header）。
 */
export function loadModel(bytes) {
    if (!bytes || bytes.byteLength < V8_HEADER_BYTES) {
        throw new Error(`v8 权重过短: ${bytes?.byteLength ?? 0} bytes`);
    }
    if (bytes.byteLength > V8_MAX_TOTAL_BYTES) {
        throw new Error(`v8 权重超过 256 KiB 上限: ${bytes.byteLength} bytes`);
    }
    const aligned = (bytes.byteOffset & 3) === 0 ? bytes : new Uint8Array(bytes);
    const ab = aligned.buffer;
    const base = aligned.byteOffset;
    const dv = new DataView(ab, base, aligned.byteLength);

    const magic = dv.getUint32(0x00, true);
    if (magic !== V8_MAGIC) throw new Error(`v8 权重 magic 不符: 0x${magic.toString(16)}`);
    const version = dv.getUint32(0x04, true);
    if (version !== V8_VERSION) throw new Error(`不支持的 v8 权重版本: ${version}`);
    const totalBytes = dv.getUint32(0x08, true);
    if (totalBytes > aligned.byteLength || totalBytes > V8_MAX_TOTAL_BYTES) {
        throw new Error(`v8 totalBytes 越界: ${totalBytes}`);
    }
    const flags = dv.getUint32(0x0C, true);

    const latinCharBuckets = dv.getUint32(0x10, true);
    const latinCharOffset = dv.getUint32(0x14, true);
    const latinWordBuckets = dv.getUint32(0x18, true);
    const latinWordOffset = dv.getUint32(0x1C, true);
    const cyrCharBuckets = dv.getUint32(0x20, true);
    const cyrCharOffset = dv.getUint32(0x24, true);
    const cyrWordBuckets = dv.getUint32(0x28, true);
    const cyrWordOffset = dv.getUint32(0x2C, true);
    const hanCharBuckets = dv.getUint32(0x30, true);
    const hanCharOffset = dv.getUint32(0x34, true);
    const bitsetCount = dv.getUint32(0x38, true);
    const bitsetOffset = dv.getUint32(0x3C, true);
    const bitsetMetaOffset = dv.getUint32(0x40, true);

    const latinChar = new Int8Array(ab, base + latinCharOffset, latinCharBuckets * 6);
    const latinWord = new Int8Array(ab, base + latinWordOffset, latinWordBuckets * 6);
    const cyrChar = new Int8Array(ab, base + cyrCharOffset, cyrCharBuckets);
    const cyrWord = new Int8Array(ab, base + cyrWordOffset, cyrWordBuckets);
    const hanChar = new Int8Array(ab, base + hanCharOffset, hanCharBuckets);

    const latinCharScales = new Float32Array(ab, base + 0x44, 6);
    const latinWordScales = new Float32Array(ab, base + 0x5C, 6);
    const latinBias = new Float32Array(ab, base + 0x74, 6);
    const cyrCharScale = dv.getFloat32(0x8C, true);
    const cyrWordScale = dv.getFloat32(0x90, true);
    const cyrBias = dv.getFloat32(0x94, true);
    const hanCharScale = dv.getFloat32(0x98, true);
    const hanBias = dv.getFloat32(0x9C, true);
    const maxChars = dv.getUint32(0xA0, true) || DEFAULT_MAX_CHARS;

    const bitsets = Object.create(null);
    for (let i = 0; i < bitsetCount; i++) {
        const metaPos = bitsetMetaOffset + i * 4;
        const langId = dv.getUint8(metaPos);
        const kind = dv.getUint8(metaPos + 1); // 0=word, 1=trigram, 2=frequent
        const lang = BITSET_LANG_BY_ID[langId];
        if (!lang) continue;
        const off = base + bitsetOffset + i * BITSET_BYTES;
        if (off + BITSET_BYTES > base + aligned.byteLength) {
            throw new Error(`v8 bitset[${i}] 越界`);
        }
        const words = new Uint32Array(ab, off, BITSET_WORDS);
        let entry = bitsets[lang];
        if (!entry) {
            entry = { word: null, trigram: null, frequent: null };
            bitsets[lang] = entry;
        }
        if (kind === 0) entry.word = words;
        else if (kind === 1) entry.trigram = words;
        else if (kind === 2) entry.frequent = words;
    }

    // 构建 SWAR 16-bit 双通道无符号打包表（w + 128 in [0, 255]），零改动 v8.bin 格式，数学 100% 逐 bit 精确
    // 每 64 位置最多 256 次累加：256 * 255 = 65280 <= 65535，绝不溢出进位
    const latinCharSwar = new Uint32Array(latinCharBuckets * 3);
    for (let i = 0; i < latinCharBuckets; i++) {
        const o = i * 6;
        const p = i * 3;
        latinCharSwar[p] = (latinChar[o] + 128) | ((latinChar[o + 1] + 128) << 16);
        latinCharSwar[p + 1] = (latinChar[o + 2] + 128) | ((latinChar[o + 3] + 128) << 16);
        latinCharSwar[p + 2] = (latinChar[o + 4] + 128) | ((latinChar[o + 5] + 128) << 16);
    }

    return {
        version,
        totalBytes,
        flags,
        maxChars,
        latinCharMask: latinCharBuckets - 1,
        latinWordMask: latinWordBuckets - 1,
        cyrCharMask: cyrCharBuckets - 1,
        cyrWordMask: cyrWordBuckets - 1,
        hanCharMask: hanCharBuckets - 1,
        latinChar,
        latinCharSwar,
        latinWord,
        cyrChar,
        cyrWord,
        hanChar,
        lcs0: latinCharScales[0], lcs1: latinCharScales[1], lcs2: latinCharScales[2],
        lcs3: latinCharScales[3], lcs4: latinCharScales[4], lcs5: latinCharScales[5],
        lws0: latinWordScales[0], lws1: latinWordScales[1], lws2: latinWordScales[2],
        lws3: latinWordScales[3], lws4: latinWordScales[4], lws5: latinWordScales[5],
        lb0: latinBias[0], lb1: latinBias[1], lb2: latinBias[2],
        lb3: latinBias[3], lb4: latinBias[4], lb5: latinBias[5],
        latinCharScales,
        latinWordScales,
        latinBias,
        cyrCharScale,
        cyrWordScale,
        cyrBias,
        hanCharScale,
        hanBias,
        bitsets,
    };
}

/** 创建可复用的打分结果容器（对齐 #11，稳态零堆分配） */
export function createScoreResult() {
    return {
        script: 'none',
        langs: LATIN_LANGS,
        logits: new Float64Array(6),
        logitsCount: 0,
        lang: undefined,
        bestIdx: 0,
        secondIdx: 1,
        margin: 0,
        featureCount: 0,
        scoredChars: 0,
        maxWordLang: undefined,
        maxWordScore: 0,
        wordEvidenceGap: 0,
        wordMaxGap: new Float64Array(6),
        wordStrongCount: new Uint16Array(6),
    };
}

function resetScore(out, script, langs, count) {
    out.script = script;
    out.langs = langs;
    out.logitsCount = count;
    out.lang = undefined;
    out.bestIdx = 0;
    out.secondIdx = count > 1 ? 1 : 0;
    out.margin = 0;
    out.featureCount = 0;
    out.scoredChars = 0;
    out.maxWordLang = undefined;
    out.maxWordScore = 0;
    out.wordEvidenceGap = 0;
    const wg = out.wordMaxGap;
    const ws = out.wordStrongCount;
    wg[0] = 0; wg[1] = 0; wg[2] = 0; wg[3] = 0; wg[4] = 0; wg[5] = 0;
    ws[0] = 0; ws[1] = 0; ws[2] = 0; ws[3] = 0; ws[4] = 0; ws[5] = 0;
    return out;
}

/**
 * Latin 6-way 寄存器展开打分（latBuf 已含首尾单空格 ' ' + w1 + ' ' + ... + ' '）。
 * 同时提取全局 Max-Evidence 与每语 wordMaxGap[6] / wordStrongCount[6]（gap >= 0.5）。
 */
export function scoreLatin(buf, len, model, out = createScoreResult()) {
    resetScore(out, 'latin', LATIN_LANGS, 6);
    if (len <= 2) return out;

    const pTable = model.latinCharSwar;
    const cTable = model.latinChar;
    const cMask = model.latinCharMask;
    const wTable = model.latinWord;
    const wMask = model.latinWordMask;
    const lws0 = model.lws0, lws1 = model.lws1, lws2 = model.lws2;
    const lws3 = model.lws3, lws4 = model.lws4, lws5 = model.lws5;

    let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0;
    let w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0;
    let nChar = 0, nWord = 0;

    // Char 1..4 gram（SWAR 3×Uint32 16-bit 双通道打包累加，每 64 步 flush，数学 100% 逐 bit 精确）
    const mainEnd = len - 3;
    let s01 = 0, s23 = 0, s45 = 0;
    let i = 0;
    for (; i < mainEnd; i++) {
        const ch0 = buf[i];
        const h1 = Math.imul(FNV_OFFSET ^ ch0, FNV_PRIME);
        const h2 = Math.imul(h1 ^ buf[i + 1], FNV_PRIME);
        const h3 = Math.imul(h2 ^ buf[i + 2], FNV_PRIME);
        const h4 = Math.imul(h3 ^ buf[i + 3], FNV_PRIME);
        const p2 = ((h2 ^ (h2 >>> 16)) & cMask) * 3;
        const p3 = ((h3 ^ (h3 >>> 16)) & cMask) * 3;
        const p4 = ((h4 ^ (h4 >>> 16)) & cMask) * 3;
        s01 = (s01 + pTable[p2] + pTable[p3] + pTable[p4]) | 0;
        s23 = (s23 + pTable[p2 + 1] + pTable[p3 + 1] + pTable[p4 + 1]) | 0;
        s45 = (s45 + pTable[p2 + 2] + pTable[p3 + 2] + pTable[p4 + 2]) | 0;
        if (ch0 !== 32) {
            const p1 = ((h1 ^ (h1 >>> 16)) & cMask) * 3;
            s01 = (s01 + pTable[p1]) | 0;
            s23 = (s23 + pTable[p1 + 1]) | 0;
            s45 = (s45 + pTable[p1 + 2]) | 0;
            nChar += 4;
        } else {
            nChar += 3;
        }
        if ((i & 63) === 63) {
            c0 += s01 & 65535; c1 += s01 >>> 16;
            c2 += s23 & 65535; c3 += s23 >>> 16;
            c4 += s45 & 65535; c5 += s45 >>> 16;
            s01 = 0; s23 = 0; s45 = 0;
        }
    }
    // flush 剩余累加器并减去 +128 偏置
    c0 += (s01 & 65535) - nChar * 128;
    c1 += (s01 >>> 16) - nChar * 128;
    c2 += (s23 & 65535) - nChar * 128;
    c3 += (s23 >>> 16) - nChar * 128;
    c4 += (s45 & 65535) - nChar * 128;
    c5 += (s45 >>> 16) - nChar * 128;
    for (; i < len; i++) {
        let h = FNV_OFFSET;
        for (let j = i; j < len; j++) {
            const cp = buf[j];
            h = Math.imul(h ^ cp, FNV_PRIME);
            if (j > i || cp !== 32) {
                const off = ((h ^ (h >>> 16)) & cMask) * 6;
                c0 += cTable[off]; c1 += cTable[off + 1]; c2 += cTable[off + 2];
                c3 += cTable[off + 3]; c4 += cTable[off + 4]; c5 += cTable[off + 5];
                nChar++;
            }
        }
    }

    // Word 2..24（SEED_WORD，保留词内 '）+ 同趟 Max-Evidence
    const wg = out.wordMaxGap;
    const ws = out.wordStrongCount;
    let maxWm = -Infinity, maxWIdx = -1, maxWScore = 0;
    let scoredLetters = 0;
    let pos = 0;
    while (pos < len) {
        while (pos < len && buf[pos] === 32) pos++;
        if (pos >= len) break;
        const start = pos;
        let wh = WORD_OFFSET;
        while (pos < len && buf[pos] !== 32) {
            const cp = buf[pos];
            wh = Math.imul(wh ^ cp, FNV_PRIME);
            if (cp !== 39) scoredLetters++;
            pos++;
        }
        const wl = pos - start;
        if (wl >= 2 && wl <= 24) {
            const off = ((wh ^ (wh >>> 16)) & wMask) * 6;
            const d0 = wTable[off];
            const d1 = wTable[off + 1];
            const d2 = wTable[off + 2];
            const d3 = wTable[off + 3];
            const d4 = wTable[off + 4];
            const d5 = wTable[off + 5];
            w0 += d0; w1 += d1; w2 += d2; w3 += d3; w4 += d4; w5 += d5;
            nWord++;

            const s0 = d0 * lws0, s1 = d1 * lws1, s2 = d2 * lws2;
            const s3 = d3 * lws3, s4 = d4 * lws4, s5 = d5 * lws5;
            let b = s0, sb = -Infinity, bi = 0;
            if (s1 > b) { sb = b; b = s1; bi = 1; } else if (s1 > sb) sb = s1;
            if (s2 > b) { sb = b; b = s2; bi = 2; } else if (s2 > sb) sb = s2;
            if (s3 > b) { sb = b; b = s3; bi = 3; } else if (s3 > sb) sb = s3;
            if (s4 > b) { sb = b; b = s4; bi = 4; } else if (s4 > sb) sb = s4;
            if (s5 > b) { sb = b; b = s5; bi = 5; } else if (s5 > sb) sb = s5;
            const gap = b - sb;
            if (gap > wg[bi]) wg[bi] = gap;
            if (gap >= STRONG_WORD_GAP) ws[bi]++;
            if (gap > maxWm) {
                maxWm = gap;
                maxWIdx = bi;
                maxWScore = b;
            }
        }
    }

    const invC = nChar > 0 ? 1 / Math.sqrt(nChar) : 0;
    const invW = nWord > 0 ? 1 / Math.sqrt(nWord) : 0;

    const r0 = c0 * model.lcs0 * invC + w0 * lws0 * invW + model.lb0;
    const r1 = c1 * model.lcs1 * invC + w1 * lws1 * invW + model.lb1;
    const r2 = c2 * model.lcs2 * invC + w2 * lws2 * invW + model.lb2;
    const r3 = c3 * model.lcs3 * invC + w3 * lws3 * invW + model.lb3;
    const r4 = c4 * model.lcs4 * invC + w4 * lws4 * invW + model.lb4;
    const r5 = c5 * model.lcs5 * invC + w5 * lws5 * invW + model.lb5;

    const logits = out.logits;
    logits[0] = r0; logits[1] = r1; logits[2] = r2;
    logits[3] = r3; logits[4] = r4; logits[5] = r5;

    let best = r0, second = -Infinity, bi = 0, si = 1;
    if (r1 > best) { second = best; si = bi; best = r1; bi = 1; } else if (r1 > second) { second = r1; si = 1; }
    if (r2 > best) { second = best; si = bi; best = r2; bi = 2; } else if (r2 > second) { second = r2; si = 2; }
    if (r3 > best) { second = best; si = bi; best = r3; bi = 3; } else if (r3 > second) { second = r3; si = 3; }
    if (r4 > best) { second = best; si = bi; best = r4; bi = 4; } else if (r4 > second) { second = r4; si = 4; }
    if (r5 > best) { second = best; si = bi; best = r5; bi = 5; } else if (r5 > second) { second = r5; si = 5; }

    out.bestIdx = bi;
    out.secondIdx = si;
    out.lang = LATIN_LANGS[bi];
    out.margin = best - second;
    out.featureCount = nChar + nWord;
    out.scoredChars = scoredLetters;
    if (maxWIdx >= 0 && maxWm > 0) {
        out.maxWordLang = LATIN_LANGS[maxWIdx];
        out.maxWordScore = maxWScore;
        out.wordEvidenceGap = maxWm;
    }
    return out;
}

/**
 * Cyrillic 2-way 1 寄存器打分（cyrBuf 已含首尾单空格），输出 2 元 logits [z, 0]。
 */
export function scoreCyrillic(buf, len, model, out = createScoreResult()) {
    resetScore(out, 'cyrillic', CYR_LANGS, 2);
    if (len <= 2) return out;

    const cTable = model.cyrChar;
    const cMask = model.cyrCharMask;
    const wTable = model.cyrWord;
    const wMask = model.cyrWordMask;
    const wScale = model.cyrWordScale;

    let cAcc = 0, wAcc = 0;
    let nChar = 0, nWord = 0;

    const mainEnd = len - 3;
    let i = 0;
    for (; i < mainEnd; i++) {
        const ch0 = buf[i];
        let h = Math.imul(FNV_OFFSET ^ ch0, FNV_PRIME);
        if (ch0 !== 32) {
            cAcc += cTable[(h ^ (h >>> 16)) & cMask];
            nChar++;
        }
        h = Math.imul(h ^ buf[i + 1], FNV_PRIME);
        cAcc += cTable[(h ^ (h >>> 16)) & cMask];
        h = Math.imul(h ^ buf[i + 2], FNV_PRIME);
        cAcc += cTable[(h ^ (h >>> 16)) & cMask];
        h = Math.imul(h ^ buf[i + 3], FNV_PRIME);
        cAcc += cTable[(h ^ (h >>> 16)) & cMask];
        nChar += 3;
    }
    for (; i < len; i++) {
        let h = FNV_OFFSET;
        for (let j = i; j < len; j++) {
            const cp = buf[j];
            h = Math.imul(h ^ cp, FNV_PRIME);
            if (j > i || cp !== 32) {
                cAcc += cTable[(h ^ (h >>> 16)) & cMask];
                nChar++;
            }
        }
    }

    const wg = out.wordMaxGap;
    const ws = out.wordStrongCount;
    let maxAbs = 0, maxSign = 0;
    let scoredLetters = 0;
    let pos = 0;
    while (pos < len) {
        while (pos < len && buf[pos] === 32) pos++;
        if (pos >= len) break;
        const start = pos;
        let wh = WORD_OFFSET;
        while (pos < len && buf[pos] !== 32) {
            wh = Math.imul(wh ^ buf[pos], FNV_PRIME);
            pos++;
        }
        const wl = pos - start;
        scoredLetters += wl;
        if (wl >= 2 && wl <= 24) {
            const wv = wTable[(wh ^ (wh >>> 16)) & wMask];
            wAcc += wv;
            nWord++;
            const absS = (wv < 0 ? -wv : wv) * wScale;
            const wi = wv >= 0 ? 0 : 1;
            if (absS > wg[wi]) wg[wi] = absS;
            if (absS >= STRONG_WORD_GAP) ws[wi]++;
            if (absS > maxAbs) { maxAbs = absS; maxSign = wv; }
        }
    }

    const invC = nChar > 0 ? 1 / Math.sqrt(nChar) : 0;
    const invW = nWord > 0 ? 1 / Math.sqrt(nWord) : 0;
    const z = cAcc * model.cyrCharScale * invC + wAcc * wScale * invW + model.cyrBias;

    out.logits[0] = z;
    out.logits[1] = 0;
    const isRu = z >= 0;
    out.bestIdx = isRu ? 0 : 1;
    out.secondIdx = isRu ? 1 : 0;
    out.lang = isRu ? 'ru' : 'uk';
    out.margin = z >= 0 ? z : -z;
    out.featureCount = nChar + nWord;
    out.scoredChars = scoredLetters;
    if (maxSign !== 0) {
        out.maxWordLang = maxSign > 0 ? 'ru' : 'uk';
        out.maxWordScore = maxAbs;
        out.wordEvidenceGap = maxAbs;
    }
    return out;
}

/**
 * Han 2-way 1 寄存器打分（hanBuf 无空格连续），仅抽 1..3 汉字 n-gram，输出 2 元 logits [z, 0]。
 */
export function scoreHan(buf, len, model, out = createScoreResult()) {
    resetScore(out, 'han', HAN_LANGS, 2);
    if (len <= 0) return out;

    const cTable = model.hanChar;
    const cMask = model.hanCharMask;
    let cAcc = 0, nChar = 0;

    const mainEnd = len - 2;
    let i = 0;
    for (; i < mainEnd; i++) {
        let h = Math.imul(FNV_OFFSET ^ buf[i], FNV_PRIME);
        cAcc += cTable[(h ^ (h >>> 16)) & cMask];
        h = Math.imul(h ^ buf[i + 1], FNV_PRIME);
        cAcc += cTable[(h ^ (h >>> 16)) & cMask];
        h = Math.imul(h ^ buf[i + 2], FNV_PRIME);
        cAcc += cTable[(h ^ (h >>> 16)) & cMask];
        nChar += 3;
    }
    for (; i < len; i++) {
        let h = FNV_OFFSET;
        for (let j = i; j < len; j++) {
            h = Math.imul(h ^ buf[j], FNV_PRIME);
            cAcc += cTable[(h ^ (h >>> 16)) & cMask];
            nChar++;
        }
    }

    const z = nChar > 0 ? cAcc * model.hanCharScale / Math.sqrt(nChar) + model.hanBias : model.hanBias;
    out.logits[0] = z;
    out.logits[1] = 0;
    const isZh = z >= 0;
    out.bestIdx = isZh ? 0 : 1;
    out.secondIdx = isZh ? 1 : 0;
    out.lang = isZh ? 'zh-Hans' : 'ja';
    out.margin = z >= 0 ? z : -z;
    out.featureCount = nChar;
    out.scoredChars = len;
    return out;
}

/**
 * 统一入口：根据 scan.script 路由到对应字系窄表专家。
 * 对 kana / hangul / other / none 零计算直返。
 */
export function scoreScan(scan, model, expert, out = createScoreResult()) {
    let script = expert ?? scan.script;
    if (script === 'mixed') {
        if (scan.cyr >= scan.latin && scan.cyr >= scan.han) script = 'cyrillic';
        else if (scan.han >= scan.latin) script = 'han';
        else script = 'latin';
    }
    if (script === 'latin') {
        return scoreLatin(scan.latBuf, scan.latBufLen, model, out);
    }
    if (script === 'cyrillic') {
        return scoreCyrillic(scan.cyrBuf, scan.cyrBufLen, model, out);
    }
    if (script === 'han') {
        return scoreHan(scan.hanBuf, scan.hanBufLen, model, out);
    }
    if (script === 'kana') {
        resetScore(out, 'kana', HAN_LANGS, 0);
        out.lang = 'ja';
        return out;
    }
    if (script === 'hangul') {
        resetScore(out, 'hangul', HAN_LANGS, 0);
        out.lang = 'ko';
        return out;
    }
    resetScore(out, script === 'other' ? 'other' : 'none', LATIN_LANGS, 0);
    return out;
}
