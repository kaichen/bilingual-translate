// v8 共享特征提取、FNV-1a 哈希与权重包解析模块（严格对齐看板 #11 契约，与 features.py 逐 bit 一致）。
import { readFileSync } from 'node:fs';

export const MAGIC = 'BTV8';
export const VERSION = 1;
export const HEADER_SIZE = 256;
export const MAX_BYTES = 262144; // 256 KiB
export const MAX_CHARS = 160;

export const LATIN_LANGS = ['en', 'fr', 'de', 'es', 'it', 'pt'];
export const CYR_LANGS = ['ru', 'uk'];       // +logit = ru, -logit = uk
export const HAN_LANGS = ['zh-Hans', 'ja'];  // +logit = zh-Hans, -logit = ja
export const BITSET_LANGS = ['en', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'uk'];

export const BITSET_KIND_WORD = 0;
export const BITSET_KIND_TRIGRAM = 1;
export const BITSET_KIND_FREQUENT = 2;
export const BITSET_BYTES = 8192;
export const BITSET_WORDS = 2048;

export const CHAR_SEED = 2166136261;
export const WORD_SEED = 2246822519;
export const FNV_PRIME = 16777619;

export function isLatin(cp) {
    if ((cp >= 0x0061 && cp <= 0x007A) || (cp >= 0x0041 && cp <= 0x005A)) return true;
    if (cp >= 0x00C0 && cp <= 0x00FF) return cp !== 0x00D7 && cp !== 0x00F7;
    return cp >= 0x0100 && cp <= 0x024F;
}

export function isCyrillic(cp) {
    return cp >= 0x0400 && cp <= 0x04FF;
}

export function isHan(cp) {
    return (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0xF900 && cp <= 0xFAFF);
}

export function isKana(cp) {
    return (cp >= 0x3040 && cp <= 0x30FF) || (cp >= 0x31F0 && cp <= 0x31FF) || (cp >= 0xFF66 && cp <= 0xFF9F);
}

export function isHangul(cp) {
    return (cp >= 0xAC00 && cp <= 0xD7AF) || (cp >= 0x1100 && cp <= 0x11FF) || (cp >= 0x3130 && cp <= 0x318F);
}

export function normalizeText(text) {
    let hasCombining = false;
    let hasSpecial = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c >= 0x0300 && c <= 0x036F) hasCombining = true;
        else if (c === 0x0130 || c === 0x2019 || c === 0x02BC) hasSpecial = true;
    }
    let out = hasCombining ? text.normalize('NFC') : text;
    if (hasSpecial) {
        out = out.replaceAll('\u0130', 'i').replaceAll('\u2019', "'").replaceAll('\u02BC', "'");
    }
    return out.toLowerCase();
}

export function fnvStep(h, cp) {
    return Math.imul(h ^ cp, FNV_PRIME) >>> 0;
}

export function fnvMix(h) {
    return (h ^ (h >>> 16)) >>> 0;
}

export function buildLatStream(text, maxChars = MAX_CHARS) {
    const norm = normalizeText(text);
    const cps = [];
    for (let i = 0; i < norm.length; i++) {
        const cp = norm.codePointAt(i);
        cps.push(cp);
        if (cp > 0xFFFF) i++;
    }
    const n = cps.length;
    const stream = [32];
    let letters = 0;
    let inWord = false;
    for (let i = 0; i < n; i++) {
        const cp = cps[i];
        if (isLatin(cp)) {
            if (letters >= maxChars) break;
            stream.push(cp);
            letters++;
            inWord = true;
        } else if (cp === 0x27 && inWord && letters < maxChars && (i + 1 < n) && isLatin(cps[i + 1])) {
            stream.push(0x27);
        } else if (inWord) {
            stream.push(32);
            inWord = false;
        }
    }
    if (letters === 0) return [];
    if (stream[stream.length - 1] !== 32) stream.push(32);
    return stream;
}

export function buildCyrStream(text, maxChars = MAX_CHARS) {
    const norm = normalizeText(text);
    const stream = [32];
    let letters = 0;
    let inWord = false;
    for (let i = 0; i < norm.length; i++) {
        const cp = norm.codePointAt(i);
        if (cp > 0xFFFF) i++;
        if (isCyrillic(cp)) {
            if (letters >= maxChars) break;
            stream.push(cp);
            letters++;
            inWord = true;
        } else if (inWord) {
            stream.push(32);
            inWord = false;
        }
    }
    if (letters === 0) return [];
    if (stream[stream.length - 1] !== 32) stream.push(32);
    return stream;
}

export function buildHanStream(text, maxChars = MAX_CHARS) {
    const stream = [];
    for (let i = 0; i < text.length; i++) {
        const cp = text.codePointAt(i);
        if (cp > 0xFFFF) i++;
        if (isHan(cp)) {
            stream.push(cp);
            if (stream.length >= maxChars) break;
        }
    }
    return stream;
}

function extractFromStream(stream, charBuckets, wordBuckets) {
    if (!stream.length) return { charIds: [], wordIds: [] };
    const charMask = charBuckets - 1;
    const wordMask = wordBuckets - 1;
    const charIds = [];
    const n = stream.length;
    for (let i = 0; i < n; i++) {
        let h = CHAR_SEED;
        const end = i + 4 < n ? i + 4 : n;
        for (let j = i; j < end; j++) {
            const cp = stream[j];
            h = Math.imul(h ^ cp, FNV_PRIME) >>> 0;
            if (j > i || cp !== 32) charIds.push(((h ^ (h >>> 16)) >>> 0) & charMask);
        }
    }
    const wordIds = [];
    let i = 0;
    while (i < n) {
        if (stream[i] === 32) { i++; continue; }
        let j = i;
        while (j < n && stream[j] !== 32) j++;
        const lw = j - i;
        if (lw >= 2 && lw <= 24) {
            let h = WORD_SEED;
            for (let k = i; k < j; k++) h = Math.imul(h ^ stream[k], FNV_PRIME) >>> 0;
            wordIds.push(((h ^ (h >>> 16)) >>> 0) & wordMask);
        }
        i = j + 1;
    }
    return { charIds, wordIds };
}

export function extractLatinFeatures(text, charBuckets = 16384, wordBuckets = 4096, maxChars = MAX_CHARS) {
    return extractFromStream(buildLatStream(text, maxChars), charBuckets, wordBuckets);
}

export function extractCyrFeatures(text, charBuckets = 8192, wordBuckets = 8192, maxChars = MAX_CHARS) {
    return extractFromStream(buildCyrStream(text, maxChars), charBuckets, wordBuckets);
}

export function extractHanFeatures(text, charBuckets = 16384, maxChars = MAX_CHARS) {
    const stream = buildHanStream(text, maxChars);
    if (!stream.length) return [];
    const charMask = charBuckets - 1;
    const ids = [];
    const n = stream.length;
    for (let i = 0; i < n; i++) {
        let h = CHAR_SEED;
        const end = i + 3 < n ? i + 3 : n;
        for (let j = i; j < end; j++) {
            h = Math.imul(h ^ stream[j], FNV_PRIME) >>> 0;
            ids.push(((h ^ (h >>> 16)) >>> 0) & charMask);
        }
    }
    return ids;
}

export function extractBitsetIds(text, script, maxChars = MAX_CHARS) {
    const stream = script === 'latin' ? buildLatStream(text, maxChars) : buildCyrStream(text, maxChars);
    const wordIds = [];
    const triIds = [];
    const n = stream.length;
    let i = 0;
    while (i < n) {
        if (stream[i] === 32 || stream[i] === 39) { i++; continue; }
        let j = i;
        while (j < n && stream[j] !== 32 && stream[j] !== 39) j++;
        const lw = j - i;
        if (lw >= 1) {
            let h = CHAR_SEED;
            for (let k = i; k < j; k++) h = Math.imul(h ^ stream[k], FNV_PRIME) >>> 0;
            wordIds.push(((h ^ (h >>> 16)) >>> 0) & 65535);
            const total = lw + 2;
            for (let p = 0; p < total - 2; p++) {
                let ht = CHAR_SEED;
                for (let t = 0; t < 3; t++) {
                    const idx = p + t;
                    const cp = (idx === 0 || idx === total - 1) ? 32 : stream[i + idx - 1];
                    ht = Math.imul(ht ^ cp, FNV_PRIME) >>> 0;
                }
                triIds.push(((ht ^ (ht >>> 16)) >>> 0) & 65535);
            }
        }
        i = j + 1;
    }
    return { wordIds, triIds };
}

export function loadModel(input = '.agents/out/language-v8/v8.bin') {
    const bytes = typeof input === 'string' ? readFileSync(input) : input;
    if (bytes.byteLength < HEADER_SIZE) throw new Error('v8 权重包过短');
    if (bytes.byteLength > MAX_BYTES) throw new Error(`v8 权重包超出 256 KiB: ${bytes.byteLength}`);
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const view = new DataView(ab);
    const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (magic !== MAGIC) throw new Error(`无效 magic: ${magic}`);
    const version = view.getUint32(0x04, true);
    if (version !== VERSION) throw new Error(`不支持的版本: ${version}`);
    const totalBytes = view.getUint32(0x08, true);
    if (totalBytes !== bytes.byteLength) throw new Error(`totalBytes 不符: ${totalBytes} vs ${bytes.byteLength}`);
    const flags = view.getUint32(0x0C, true);

    const latinCharBuckets = view.getUint32(0x10, true);
    const latinCharOffset = view.getUint32(0x14, true);
    const latinWordBuckets = view.getUint32(0x18, true);
    const latinWordOffset = view.getUint32(0x1C, true);
    const cyrCharBuckets = view.getUint32(0x20, true);
    const cyrCharOffset = view.getUint32(0x24, true);
    const cyrWordBuckets = view.getUint32(0x28, true);
    const cyrWordOffset = view.getUint32(0x2C, true);
    const hanCharBuckets = view.getUint32(0x30, true);
    const hanCharOffset = view.getUint32(0x34, true);
    const bitsetCount = view.getUint32(0x38, true);
    const bitsetOffset = view.getUint32(0x3C, true);
    const bitsetMetaOffset = view.getUint32(0x40, true);

    const latinCharScales = new Float32Array(ab, 0x44, 6);
    const latinWordScales = new Float32Array(ab, 0x5C, 6);
    const latinBias = new Float32Array(ab, 0x74, 6);
    const cyrCharScale = view.getFloat32(0x8C, true);
    const cyrWordScale = view.getFloat32(0x90, true);
    const cyrBias = view.getFloat32(0x94, true);
    const hanCharScale = view.getFloat32(0x98, true);
    const hanBias = view.getFloat32(0x9C, true);
    const maxChars = view.getUint32(0xA0, true) || MAX_CHARS;

    const latinChar = new Int8Array(ab, latinCharOffset, latinCharBuckets * 6);
    const latinWord = new Int8Array(ab, latinWordOffset, latinWordBuckets * 6);
    const cyrChar = new Int8Array(ab, cyrCharOffset, cyrCharBuckets);
    const cyrWord = new Int8Array(ab, cyrWordOffset, cyrWordBuckets);
    const hanChar = new Int8Array(ab, hanCharOffset, hanCharBuckets);

    const bitsets = new Map();
    for (let i = 0; i < bitsetCount; i++) {
        const metaPos = bitsetMetaOffset + i * 4;
        const langId = view.getUint8(metaPos);
        const kind = view.getUint8(metaPos + 1);
        const lang = BITSET_LANGS[langId];
        const bits = new Uint32Array(ab, bitsetOffset + i * BITSET_BYTES, BITSET_WORDS);
        bitsets.set(`${lang}:${kind}`, bits);
    }

    return {
        totalBytes,
        flags,
        maxChars,
        latinCharBuckets,
        latinWordBuckets,
        cyrCharBuckets,
        cyrWordBuckets,
        hanCharBuckets,
        latinChar,
        latinWord,
        latinCharScales,
        latinWordScales,
        latinBias,
        cyrChar,
        cyrWord,
        cyrCharScale,
        cyrWordScale,
        cyrBias,
        hanChar,
        hanCharScale,
        hanBias,
        bitsetCount,
        bitsets,
    };
}

export function scoreLatin(model, text) {
    const { charIds, wordIds } = extractLatinFeatures(text, model.latinCharBuckets, model.latinWordBuckets, model.maxChars);
    if (!charIds.length) return null;
    const logits = new Float64Array(6);
    const lc = model.latinChar;
    const cNorm = Math.sqrt(charIds.length);
    for (let i = 0; i < charIds.length; i++) {
        const off = charIds[i] * 6;
        logits[0] += lc[off];
        logits[1] += lc[off + 1];
        logits[2] += lc[off + 2];
        logits[3] += lc[off + 3];
        logits[4] += lc[off + 4];
        logits[5] += lc[off + 5];
    }
    for (let c = 0; c < 6; c++) logits[c] = logits[c] * model.latinCharScales[c] / cNorm + model.latinBias[c];

    let maxWordMargin = -Infinity;
    let maxWordIdx = -1;
    let maxWordScore = 0;
    const wordMaxGap = new Float32Array(6);
    const wordStrongCount = new Uint8Array(6);
    if (wordIds.length) {
        const lw = model.latinWord;
        const wSc = model.latinWordScales;
        const wNorm = Math.sqrt(wordIds.length);
        let w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0;
        for (let i = 0; i < wordIds.length; i++) {
            const off = wordIds[i] * 6;
            const v0 = lw[off], v1 = lw[off + 1], v2 = lw[off + 2];
            const v3 = lw[off + 3], v4 = lw[off + 4], v5 = lw[off + 5];
            w0 += v0; w1 += v1; w2 += v2; w3 += v3; w4 += v4; w5 += v5;
            const s0 = v0 * wSc[0], s1 = v1 * wSc[1], s2 = v2 * wSc[2];
            const s3 = v3 * wSc[3], s4 = v4 * wSc[4], s5 = v5 * wSc[5];
            let b1 = s0, b2 = -Infinity, bi = 0;
            if (s1 > b1) { b2 = b1; b1 = s1; bi = 1; } else b2 = s1;
            if (s2 > b1) { b2 = b1; b1 = s2; bi = 2; } else if (s2 > b2) b2 = s2;
            if (s3 > b1) { b2 = b1; b1 = s3; bi = 3; } else if (s3 > b2) b2 = s3;
            if (s4 > b1) { b2 = b1; b1 = s4; bi = 4; } else if (s4 > b2) b2 = s4;
            if (s5 > b1) { b2 = b1; b1 = s5; bi = 5; } else if (s5 > b2) b2 = s5;
            const gap = b1 - b2;
            if (gap > wordMaxGap[bi]) wordMaxGap[bi] = gap;
            if (gap >= 0.5) wordStrongCount[bi]++;
            if (gap > maxWordMargin) { maxWordMargin = gap; maxWordIdx = bi; maxWordScore = b1; }
        }
        logits[0] += w0 * wSc[0] / wNorm;
        logits[1] += w1 * wSc[1] / wNorm;
        logits[2] += w2 * wSc[2] / wNorm;
        logits[3] += w3 * wSc[3] / wNorm;
        logits[4] += w4 * wSc[4] / wNorm;
        logits[5] += w5 * wSc[5] / wNorm;
    }

    let best = 0, second = 1;
    if (logits[1] > logits[0]) { best = 1; second = 0; }
    for (let c = 2; c < 6; c++) {
        if (logits[c] > logits[best]) { second = best; best = c; }
        else if (logits[c] > logits[second]) second = c;
    }
    return {
        script: 'latin',
        langs: LATIN_LANGS,
        lang: LATIN_LANGS[best],
        logits,
        bestIdx: best,
        secondIdx: second,
        charCount: charIds.length,
        wordCount: wordIds.length,
        maxWordLang: maxWordIdx >= 0 ? LATIN_LANGS[maxWordIdx] : undefined,
        maxWordScore,
        wordEvidenceGap: maxWordIdx >= 0 ? maxWordMargin : 0,
        wordMaxGap,
        wordStrongCount,
    };
}

export function scoreCyr(model, text) {
    const { charIds, wordIds } = extractCyrFeatures(text, model.cyrCharBuckets, model.cyrWordBuckets, model.maxChars);
    if (!charIds.length) return null;
    let cSum = 0;
    const cc = model.cyrChar;
    for (let i = 0; i < charIds.length; i++) cSum += cc[charIds[i]];
    let z = cSum * model.cyrCharScale / Math.sqrt(charIds.length) + model.cyrBias;
    if (wordIds.length) {
        let wSum = 0;
        const cw = model.cyrWord;
        for (let i = 0; i < wordIds.length; i++) wSum += cw[wordIds[i]];
        z += wSum * model.cyrWordScale / Math.sqrt(wordIds.length);
    }
    const logits = new Float64Array([z, 0]);
    const bestIdx = z >= 0 ? 0 : 1;
    return {
        script: 'cyrillic',
        langs: CYR_LANGS,
        lang: CYR_LANGS[bestIdx],
        logits,
        bestIdx,
        secondIdx: 1 - bestIdx,
        logit: z,
        charCount: charIds.length,
        wordCount: wordIds.length,
    };
}

export function scoreHan(model, text) {
    const charIds = extractHanFeatures(text, model.hanCharBuckets, model.maxChars);
    if (!charIds.length) return null;
    let sum = 0;
    const hc = model.hanChar;
    for (let i = 0; i < charIds.length; i++) sum += hc[charIds[i]];
    const z = sum * model.hanCharScale / Math.sqrt(charIds.length) + model.hanBias;
    const logits = new Float64Array([z, 0]);
    const bestIdx = z >= 0 ? 0 : 1;
    return {
        script: 'han',
        langs: HAN_LANGS,
        lang: HAN_LANGS[bestIdx],
        logits,
        bestIdx,
        secondIdx: 1 - bestIdx,
        logit: z,
        charCount: charIds.length,
    };
}

export function queryBitset(model, text, lang, kind = BITSET_KIND_WORD) {
    const bits = model.bitsets.get(`${lang}:${kind}`);
    if (!bits) return null;
    const script = lang === 'ru' || lang === 'uk' ? 'cyr' : 'latin';
    const { wordIds, triIds } = extractBitsetIds(text, script, model.maxChars);
    const ids = kind === BITSET_KIND_TRIGRAM ? triIds : wordIds;
    if (!ids.length) return 0;
    let hit = 0;
    for (let i = 0; i < ids.length; i++) {
        const b = ids[i];
        if ((bits[b >>> 5] >>> (b & 31)) & 1) hit++;
    }
    return hit / ids.length;
}
