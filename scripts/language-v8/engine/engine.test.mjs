import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { FNV_OFFSET, WORD_OFFSET, FNV_PRIME, mixHash, hashString } from './hash.mjs';
import {
    ASCII_CLASS, CLS_LATIN, LATIN_EXT_BASE, LATIN_EXT_CLASS,
    CYR_BASE, CYR_INFO, isKanaBMP, isForeignScriptBMP, isExtraLatinLetterBMP, isCyrillicExtBMP,
} from './tables.mjs';
import { createScanResult, scanText } from './scanner.mjs';
import { BITSET_BYTES, BITSET_WORDS, buildBitset, createVocabResult, queryBitset } from './bitset-vocab.mjs';
import {
    V8_MAGIC, V8_VERSION, V8_HEADER_BYTES,
    LATIN_LANGS, CYR_LANGS, HAN_LANGS,
    loadModel, createScoreResult, scoreScan,
} from './scorer.mjs';
import { createBoundaryResult, findBoundaries } from './boundaries.mjs';

function bufToString(buf, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCodePoint(buf[i]);
    return s;
}

/** 构造用于单测与基准的合成 v8.bin（严格按 #11 布局） */
function makeSyntheticV8Bin({
    latinCharBuckets = 16384,
    latinWordBuckets = 8192,
    cyrCharBuckets = 8192,
    cyrWordBuckets = 8192,
    hanCharBuckets = 16384,
    bitsets = [],
    maxChars = 160,
} = {}) {
    const align4 = n => (n + 3) & ~3;
    let off = V8_HEADER_BYTES;
    const latinCharOffset = off; off += align4(latinCharBuckets * 6);
    const latinWordOffset = off; off += align4(latinWordBuckets * 6);
    const cyrCharOffset = off; off += align4(cyrCharBuckets);
    const cyrWordOffset = off; off += align4(cyrWordBuckets);
    const hanCharOffset = off; off += align4(hanCharBuckets);
    const bitsetOffset = off; off += bitsets.length * BITSET_BYTES;
    const bitsetMetaOffset = off; off += align4(bitsets.length * 4);
    const totalBytes = off;

    const ab = new ArrayBuffer(totalBytes);
    const dv = new DataView(ab);
    dv.setUint32(0x00, V8_MAGIC, true);
    dv.setUint32(0x04, V8_VERSION, true);
    dv.setUint32(0x08, totalBytes, true);
    dv.setUint32(0x0C, 0, true);
    dv.setUint32(0x10, latinCharBuckets, true);
    dv.setUint32(0x14, latinCharOffset, true);
    dv.setUint32(0x18, latinWordBuckets, true);
    dv.setUint32(0x1C, latinWordOffset, true);
    dv.setUint32(0x20, cyrCharBuckets, true);
    dv.setUint32(0x24, cyrCharOffset, true);
    dv.setUint32(0x28, cyrWordBuckets, true);
    dv.setUint32(0x2C, cyrWordOffset, true);
    dv.setUint32(0x30, hanCharBuckets, true);
    dv.setUint32(0x34, hanCharOffset, true);
    dv.setUint32(0x38, bitsets.length, true);
    dv.setUint32(0x3C, bitsetOffset, true);
    dv.setUint32(0x40, bitsetMetaOffset, true);

    const latCharScales = new Float32Array(ab, 0x44, 6);
    const latWordScales = new Float32Array(ab, 0x5C, 6);
    const latBias = new Float32Array(ab, 0x74, 6);
    for (let c = 0; c < 6; c++) {
        latCharScales[c] = 0.08 + c * 0.01;
        latWordScales[c] = 0.12 + c * 0.01;
        latBias[c] = -0.1 + c * 0.05;
    }
    dv.setFloat32(0x8C, 0.09, true);
    dv.setFloat32(0x90, 0.14, true);
    dv.setFloat32(0x94, 0.03, true);
    dv.setFloat32(0x98, 0.11, true);
    dv.setFloat32(0x9C, -0.02, true);
    dv.setUint32(0xA0, maxChars, true);

    // 填入可复现伪随机 int8 权重（用于与朴素参考实现逐 bit 对齐）
    const fillInt8 = (offset, length, seed) => {
        const arr = new Int8Array(ab, offset, length);
        let x = seed >>> 0;
        for (let i = 0; i < length; i++) {
            x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
            arr[i] = ((x >>> 24) & 0xFF) - 128;
        }
        return arr;
    };
    const lc = fillInt8(latinCharOffset, latinCharBuckets * 6, 11);
    const lw = fillInt8(latinWordOffset, latinWordBuckets * 6, 22);
    const cc = fillInt8(cyrCharOffset, cyrCharBuckets, 33);
    const cw = fillInt8(cyrWordOffset, cyrWordBuckets, 44);
    const hc = fillInt8(hanCharOffset, hanCharBuckets, 55);

    bitsets.forEach((b, i) => {
        new Uint32Array(ab, bitsetOffset + i * BITSET_BYTES, BITSET_WORDS).set(b.bits);
        dv.setUint8(bitsetMetaOffset + i * 4, b.langId);
        dv.setUint8(bitsetMetaOffset + i * 4 + 1, b.kind);
    });

    return { bytes: new Uint8Array(ab), tables: { lc, lw, cc, cw, hc } };
}

/** 朴素参考打分器：逐字严格按 #11 契约从字符串计算，用于一致性校验 */
function refScoreLatin(text, model) {
    const norm = text.normalize('NFC');
    let letters = '';
    const words = [];
    let cur = '';
    let pendingApos = false;
    let total = 0;
    for (const ch of norm) {
        if (ch === "'" || ch === '\u2019' || ch === '\u02bc') {
            if (cur && !pendingApos) pendingApos = true;
            else {
                if (cur) { words.push(cur); cur = ''; }
                pendingApos = false;
            }
            continue;
        }
        const cp = ch.codePointAt(0);
        const isLat = (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) ||
            (cp >= 0xC0 && cp <= 0x24F && cp !== 0xD7 && cp !== 0xF7);
        if (isLat) {
            if (total < model.maxChars) {
                const low = cp === 0x0130 ? 'i' : ch.toLowerCase();
                if (pendingApos) { cur += "'"; pendingApos = false; }
                cur += low;
                total++;
            } else {
                pendingApos = false;
            }
        } else {
            if (cur) { words.push(cur); cur = ''; }
            pendingApos = false;
        }
    }
    if (cur) words.push(cur);
    if (!words.length) return null;
    letters = ' ' + words.join(' ') + ' ';
    const cps = [...letters].map(c => c.codePointAt(0));
    const cAcc = new Float64Array(6);
    let nChar = 0;
    for (let i = 0; i < cps.length; i++) {
        let h = FNV_OFFSET;
        for (let j = i; j < Math.min(i + 4, cps.length); j++) {
            h = Math.imul(h ^ cps[j], FNV_PRIME) >>> 0;
            if (j > i || cps[j] !== 32) {
                const idx = (mixHash(h) & model.latinCharMask) * 6;
                for (let c = 0; c < 6; c++) cAcc[c] += model.latinChar[idx + c];
                nChar++;
            }
        }
    }
    const wAcc = new Float64Array(6);
    let nWord = 0;
    for (const w of words) {
        if (w.length < 2 || w.length > 24) continue;
        const idx = (mixHash(hashString(w, WORD_OFFSET)) & model.latinWordMask) * 6;
        for (let c = 0; c < 6; c++) wAcc[c] += model.latinWord[idx + c];
        nWord++;
    }
    const out = new Float64Array(6);
    for (let c = 0; c < 6; c++) {
        out[c] = (nChar ? cAcc[c] * model.latinCharScales[c] / Math.sqrt(nChar) : 0) +
            (nWord ? wAcc[c] * model.latinWordScales[c] / Math.sqrt(nWord) : 0) +
            model.latinBias[c];
    }
    return out;
}

test('FNV-1a 哈希与 #11 契约一致', () => {
    assert.equal(FNV_OFFSET, 2166136261);
    assert.equal(WORD_OFFSET, 2246822519);
    assert.equal(FNV_PRIME, 16777619);
    const h = hashString("it's", WORD_OFFSET);
    let ref = 2246822519 >>> 0;
    for (const ch of "it's") ref = Math.imul(ref ^ ch.codePointAt(0), 16777619) >>> 0;
    assert.equal(h, ref);
    assert.equal(mixHash(h), (ref ^ (ref >>> 16)) >>> 0);
});

test('tables.mjs 与 BMP Unicode 属性正则无假阳性/漏判', () => {
    const reL = /^\p{L}$/u;
    const reLat = /^\p{Script=Latin}$/u;
    const reCyr = /^\p{Script=Cyrillic}$/u;
    const reHan = /^\p{Script=Han}$/u;
    const reKana = /^[\p{Script=Hiragana}\p{Script=Katakana}]$/u;
    const reHangul = /^\p{Script=Hangul}$/u;
    for (let cp = 0; cp < 0x2000; cp++) {
        const ch = String.fromCharCode(cp);
        const isL = reL.test(ch);
        const known = reLat.test(ch) || reCyr.test(ch) || reHan.test(ch) || reKana.test(ch) || reHangul.test(ch) || cp === 0x30FC;
        if (isForeignScriptBMP(cp)) {
            assert.equal(isL && !known, true, `foreignScript 假阳性 U+${cp.toString(16)}`);
        } else if (cp >= 0x0250 && isL && !known) {
            assert.fail(`foreignScript 漏判 U+${cp.toString(16)}`);
        }
        if (cp >= LATIN_EXT_BASE && cp < 0x0250) {
            assert.equal(LATIN_EXT_CLASS[cp - LATIN_EXT_BASE] !== 0, reLat.test(ch), `latinExt 不符 U+${cp.toString(16)}`);
        }
        if (cp >= CYR_BASE && cp <= 0x04FF && !(cp >= 0x0482 && cp <= 0x0489)) {
            assert.equal((CYR_INFO[cp - CYR_BASE] & 1) !== 0, reCyr.test(ch), `cyr 不符 U+${cp.toString(16)}`);
        }
        if (cp < 128) {
            assert.equal(ASCII_CLASS[cp] === CLS_LATIN, reLat.test(ch), `ascii 不符 U+${cp.toString(16)}`);
        }
        if (cp >= 0x0250 && cp < 0x2000) {
            assert.equal(isExtraLatinLetterBMP(cp), isL && reLat.test(ch), `extraLat 不符 U+${cp.toString(16)}`);
        }
        if (cp >= 0x0500 && cp < 0x2000) {
            assert.equal(isCyrillicExtBMP(cp), isL && reCyr.test(ch), `cyrExt 不符 U+${cp.toString(16)}`);
        }
    }
    // 全 BMP 精确校验 isKanaBMP（排除 ゠ U+30A0、中点 ・ U+30FB、浊音组合符 0x3099..0x309C）
    for (let cp = 0; cp <= 0xFFFF; cp++) {
        if (cp >= 0xD800 && cp <= 0xDFFF) continue;
        const ch = String.fromCharCode(cp);
        const expectKana = (reKana.test(ch) && reL.test(ch)) || cp === 0x30FC || cp === 0xFF70;
        assert.equal(isKanaBMP(cp), expectKana, `isKanaBMP 不符 U+${cp.toString(16)}`);
    }
    assert.equal(isKanaBMP(0x30FB), false);
    assert.equal(isKanaBMP(0x30A0), false);
    assert.equal(isKanaBMP(0x30FC), true);
});

test('scanner.mjs 规范化、撇号、组合音标、封顶与特征标志', () => {
    const sc = createScanResult();

    // 撇号保留词内、剥离首尾与连续、支持 ’ 和 ʼ
    scanText("L’eau 'hello' it's l''eau don\u02BCt '", 0, undefined, sc);
    assert.equal(bufToString(sc.latBuf, sc.latBufLen), " l'eau hello it's l eau don't ");
    assert.equal(sc.hasApostrophe, true);
    assert.equal(sc.hasCombining, false);

    // U+0130 (İ) -> i 且计入 foreignLat
    scanText('İstanbul', 0, undefined, sc);
    assert.equal(bufToString(sc.latBuf, sc.latBufLen), ' istanbul ');
    assert.equal(sc.foreignLat, 1);

    // 组合音标按需 NFC fallback（且清空 edge/cutBuf 防坐标错位）
    scanText('cafe\u0301. 中文测试', 0, undefined, sc);
    assert.equal(sc.hasCombining, true);
    assert.equal(sc.edge, -1);
    assert.equal(sc.cutCount, 0);
    assert.equal(bufToString(sc.latBuf, sc.latBufLen), ' café ');

    // 德语大写 ẞ (U+1E9E) 不计 foreignLat 且写入 ß (U+00DF)
    scanText('GROẞE STRAẞE', 0, undefined, sc);
    assert.equal(sc.foreignLat, 0);
    assert.equal(bufToString(sc.latBuf, sc.latBufLen), ' große straße ');

    // 中文译名含片假名中点 ・ (U+30FB) 不得误计为 kana
    scanText('阿尔伯特・爱因斯坦・物理', 0, undefined, sc);
    assert.equal(sc.kana, 0);
    assert.equal(sc.script, 'han');

    // 乌语词内撇号（ASCII '、’、ʼ）不得粘连 cyrBuf
    scanText("об'єкт дерева", 0, undefined, sc);
    assert.equal(bufToString(sc.cyrBuf, sc.cyrBufLen), ' об єкт дерева ');
    scanText('об\u2019єкт \u02BCя', 0, undefined, sc);
    assert.equal(bufToString(sc.cyrBuf, sc.cyrBufLen), ' об єкт я ');

    // 词间夹 IPA 音标（如 ɲ）与西里尔扩展字母不得粘连 latBuf / cyrBuf
    scanText('baɲa', 0, undefined, sc);
    assert.equal(bufToString(sc.latBuf, sc.latBufLen), ' ba a ');
    assert.equal(sc.foreignLat, 1);
    scanText('a\u0500b', 0, undefined, sc);
    assert.equal(bufToString(sc.latBuf, sc.latBufLen), ' a b ');
    assert.equal(sc.foreignCyr, 1);

    // 160 字母封顶：latBuf 最多 160 字母，但全量计数仍统计完整长度
    const longLat = 'word '.repeat(60); // 240 字母
    scanText(longLat, 0, undefined, sc);
    assert.equal(sc.latin, 240);
    assert.equal(sc.letters, 240);
    const bufStr = bufToString(sc.latBuf, sc.latBufLen);
    assert.equal(bufStr.replace(/ /g, '').length, 160);
    assert.equal(bufStr.startsWith(' ') && bufStr.endsWith(' '), true);

    // 韩语 hangul >= 1 即可识别；日语长音符 U+30FC 不计 foreignScript
    scanText('가 UI', 0, undefined, sc);
    assert.equal(sc.hangul, 1);
    assert.equal(sc.script, 'hangul');
    scanText('データの送信中', 0, undefined, sc);
    assert.equal(sc.foreignScript, 0);
    assert.equal(sc.script, 'kana');

    // 俄语 / 乌语独有字母 & 非俄乌西里尔
    scanText('объёмный', 0, undefined, sc);
    assert.equal(sc.ruUnique, 3); // ъ, ё, ы
    assert.equal(sc.ukUnique, 0);
    assert.equal(sc.foreignCyr, 0);
    scanText('Київ є ґ', 0, undefined, sc);
    assert.equal(sc.ukUnique, 3); // ї, є, ґ
    scanText('Қазақстан', 0, undefined, sc);
    assert.ok(sc.foreignCyr >= 2);

    // 粤语 / 文言 / 现代汉语标志
    scanText('呢個唔係咁嘅', 0, undefined, sc);
    assert.equal(sc.hasCantonese, true);
    scanText('子曰学而时习之不亦说乎', 0, undefined, sc);
    assert.equal(sc.hasClassicalZh, true);
    scanText('这是一个测试句子', 0, undefined, sc);
    assert.equal(sc.hasModernZh, true);
    assert.equal(sc.script, 'han');
});

test('scorer.mjs 与朴素参考实现逐 bit 一致（Latin / Cyrillic / Han + Max-Evidence）', () => {
    const enWordBits = buildBitset(['the', 'quick', 'brown', 'fox']);
    const enGramBits = buildBitset([' th', 'the', 'he ', ' fo', 'fox', 'ox ']);
    const enFreqBits = buildBitset(['the']);
    const { bytes } = makeSyntheticV8Bin({
        bitsets: [
            { langId: 0, kind: 0, bits: enWordBits },
            { langId: 0, kind: 1, bits: enGramBits },
            { langId: 0, kind: 2, bits: enFreqBits },
        ],
    });
    assert.ok(bytes.byteLength <= 262144);
    const model = loadModel(bytes);
    const sc = createScanResult();
    const sr = createScoreResult();

    // Latin 6-way 一致性
    const samples = [
        "Hello, it's a quick brown fox!",
        "GNU Lesser General Public License, Version 2.1 oder neuer",
        "L’édition française d’aujourd’hui est prête.",
        "İstanbul ve Şanlıurfa çok güzel şehirlerdir.",
        'alpha beta gamma '.repeat(40),
    ];
    for (const s of samples) {
        scanText(s, 0, s.length, sc, model.maxChars);
        scoreScan(sc, model, 'latin', sr);
        const ref = refScoreLatin(s, model);
        for (let c = 0; c < 6; c++) {
            assert.ok(Math.abs(sr.logits[c] - ref[c]) < 1e-12, `Latin[${c}] 误差: ${s}`);
        }
        assert.equal(sr.wordMaxGap.length, 6);
        assert.equal(sr.wordStrongCount.length, 6);
    }

    // Cyrillic 2-way 输出 [z, 0]
    scanText('Привет мир, это тест.', 0, undefined, sc, model.maxChars);
    scoreScan(sc, model, undefined, sr);
    assert.equal(sr.script, 'cyrillic');
    assert.deepEqual(sr.langs, CYR_LANGS);
    assert.equal(sr.logits[1], 0);
    assert.equal(sr.lang, sr.logits[0] >= 0 ? 'ru' : 'uk');

    // Han 2-way 输出 [z, 0]
    scanText('中文测试文本汉字特征', 0, undefined, sc, model.maxChars);
    scoreScan(sc, model, undefined, sr);
    assert.equal(sr.script, 'han');
    assert.deepEqual(sr.langs, HAN_LANGS);
    assert.equal(sr.logits[1], 0);
    assert.equal(sr.lang, sr.logits[0] >= 0 ? 'zh-Hans' : 'ja');

    // Kana / Hangul / Other 零打分直返
    scanText('ありがとうございます', 0, undefined, sc);
    scoreScan(sc, model, undefined, sr);
    assert.equal(sr.script, 'kana');
    assert.equal(sr.lang, 'ja');
    assert.equal(sr.featureCount, 0);

    scanText('안녕', 0, undefined, sc);
    scoreScan(sc, model, undefined, sr);
    assert.equal(sr.script, 'hangul');
    assert.equal(sr.lang, 'ko');
    assert.equal(sr.featureCount, 0);

    // bitset 查询核对
    scanText("the quick red dog's fox", 0, undefined, sc);
    const v = queryBitset(sc, 'en', model, createVocabResult());
    // 按空格和撇号分词: the, quick, red, dog, s, fox (6 词，命中 the/quick/fox = 3)
    assert.equal(v.wordCount, 6);
    assert.equal(v.words, 3 / 6);
    assert.equal(v.frequent, 1 / 6);
    assert.ok(v.grams > 0);
    assert.equal(queryBitset(sc, 'de', model), null);
});

test('boundaries.mjs 显式边界、单一字系切换与缓存复用', () => {
    const { bytes } = makeSyntheticV8Bin();
    const model = loadModel(bytes);
    const out = createBoundaryResult();

    // 显式 slots: O(k) 切分
    findBoundaries({ text: 'Hello world 中文测试', slots: [{ start: 0, end: 11, lang: 'en' }, { start: 12, end: 16, lang: 'zh-Hans' }] }, model, out);
    assert.equal(out.usedExplicit, true);
    assert.equal(out.count, 3); // [0..11], [11..12], [12..16]
    assert.equal(out.segments[0].langHint, 'en');
    assert.equal(out.segments[2].langHint, 'zh-Hans');

    // 非法 slots 抛 RangeError
    assert.throws(() => {
        findBoundaries({ text: 'abc', slots: [{ start: 2, end: 1 }] }, model, out);
    }, RangeError);

    // 显式 hints
    findBoundaries({ text: 'Alpha Beta Gamma', hints: [{ start: 6, end: 10, lang: 'fr' }] }, model, out);
    assert.equal(out.usedExplicit, true);
    assert.equal(out.count, 3);
    assert.equal(out.segments[1].langHint, 'fr');

    // 单一字系切换快路径（无正则）
    const mixed = '这是一段足够长的中文说明文本，用于测试字系边界。This is a sufficiently long English sentence for boundary detection.';
    findBoundaries({ text: mixed }, model, out);
    assert.equal(out.usedExplicit, false);
    assert.equal(out.count, 2);
    assert.equal(out.segments[0].hasScan, true);
    assert.equal(out.segments[1].hasScan, true);
    assert.equal(out.segments[0].scan.script, 'han');
    assert.equal(out.segments[1].scan.script, 'latin');

    // 无句界纯文本直接返回整段且不重扫
    const plain = 'simple button label';
    findBoundaries({ text: plain }, model, out);
    assert.equal(out.count, 1);
    assert.equal(out.segments[0].start, 0);
    assert.equal(out.segments[0].end, plain.length);
    assert.equal(out.segments[0].hasScan, true);
    assert.equal(out.segments[0].scan, out.wholeScan);

    // 同语多句长段合并回整段时复用已缓存的 score（不丢弃重算）
    const { bytes: cohBytes } = makeSyntheticV8Bin();
    cohBytes.fill(0, V8_HEADER_BYTES);
    new Float32Array(cohBytes.buffer, 0x74, 6).set([8, 0, 0, 0, 0, 0]);
    const cohModel = loadModel(cohBytes);
    const multiSent = 'This is the first English sentence with enough words. And here is the second English sentence with plenty of words too.';
    findBoundaries({ text: multiSent }, cohModel, out);
    assert.equal(out.count, 1);
    assert.equal(out.segments[0].hasScore, true);
    assert.equal(out.segments[0].score.lang, 'en');
    assert.equal(out.segments[0].scan, out.wholeScan);

    // 显式测试 foreignLat 短路（2+ 个波/捷/土变音符且无字系切换）
    const plText = 'Łódź jest dużym miastem w Polsce. Znajduje się w środku kraju i ma długą historię.';
    findBoundaries({ text: plText }, model, out);
    assert.equal(out.count, 1);
    assert.ok(out.wholeScan.foreignLat >= 2);
    assert.equal(out.segments[0].scan, out.wholeScan);

    // 显式测试首尾句定理（多句长段首尾同语直接返回整段，中间句即便存在不触发 O(k) 切分）
    const longSame = 'First English sentence here with plenty of words. Second sentence with some words. Third sentence with more words. Fourth English sentence at the end with plenty of words.';
    findBoundaries({ text: longSame }, cohModel, out);
    assert.equal(out.count, 1);
    assert.equal(out.segments[0].scan, out.wholeScan);

    // 纯日文/纯韩文长段跳过子句切分
    const jaLong = 'これは最初の日本語の文章です。これは二番目の日本語の文章です。さらに三番目の文章もあります。';
    findBoundaries({ text: jaLong }, model, out);
    assert.equal(out.count, 1);
    assert.equal(out.segments[0].scan.script, 'kana');
});

test('开放开发集 0 误伤检验与相对 v2 han2 微基准加速比', () => {
    const mainOpenDir = '/Users/kaichen/workspace/FluentRead/.agents/out/language-v2/open';
    const v2DomainPath = '/Users/kaichen/workspace/FluentRead/.agents/out/language-v2/domain.bin';
    if (!existsSync(mainOpenDir)) return;

    const load = name => readFileSync(`${mainOpenDir}/${name}.jsonl`, 'utf8').trim().split('\n').map(JSON.parse);
    const ui = load('ui');
    const prose = load('prose');
    const wiki = load('wiki');
    const unknown = load('unknown');

    const sc = createScanResult();
    const checkZeroFp = (name, rows) => {
        let fLat = 0, fCyr = 0, fScr = 0;
        for (const r of rows) {
            scanText(r.text, 0, r.text.length, sc);
            if (sc.foreignLat > 0) fLat++;
            if (sc.foreignCyr > 0) fCyr++;
            if (sc.foreignScript > 0) fScr++;
        }
        console.log(`[fp-check] ${name} (n=${rows.length}): foreignLat=${fLat}, foreignCyr=${fCyr}, foreignScript=${fScr}`);
        return { fLat, fCyr, fScr };
    };
    const uiFp = checkZeroFp('ui', ui);
    const proseFp = checkZeroFp('prose', prose);
    assert.equal(uiFp.fLat, 0, 'ui foreignLat 必须 0 误伤');
    assert.equal(uiFp.fCyr, 0, 'ui foreignCyr 必须 0 误伤');
    assert.equal(uiFp.fScr, 0, 'ui foreignScript 必须 0 误伤');
    assert.equal(proseFp.fLat, 0, 'prose foreignLat 必须 0 误伤');
    assert.equal(proseFp.fCyr, 0, 'prose foreignCyr 必须 0 误伤');
    assert.equal(proseFp.fScr, 0, 'prose foreignScript 必须 0 误伤');

    // unknown 瞬判拦截率
    let unkFast = 0;
    for (const r of unknown) {
        scanText(r.text, 0, r.text.length, sc);
        if (sc.foreignScript > 0 || sc.foreignLat > 0 || sc.foreignCyr > 0) unkFast++;
    }
    console.log(`[unknown-fast] ${unkFast}/${unknown.length} (${(unkFast / unknown.length * 100).toFixed(1)}%)`);
    assert.ok(unkFast / unknown.length > 0.45, 'unknown 瞬判拦截率应 > 45%');

    // 微基准：使用模拟高置信单语权重反映真实训练模型稳态延迟（避免随机权重触发假多语切分）
    const enBit = buildBitset(['the', 'and', 'of', 'to', 'in', 'a', 'is', 'that', 'for', 'it']);
    const { bytes } = makeSyntheticV8Bin({
        bitsets: [
            { langId: 0, kind: 0, bits: enBit },
            { langId: 0, kind: 1, bits: enBit },
        ],
    });
    new Float32Array(bytes.buffer, 0x74, 6).set([60, 0, 0, 0, 0, 0]);
    const dvCoh = new DataView(bytes.buffer);
    dvCoh.setFloat32(0x94, 60.0, true);
    dvCoh.setFloat32(0x9C, 60.0, true);
    const model = loadModel(bytes);
    const bOut = createBoundaryResult();
    const vOut = createVocabResult();

    const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    const bench = (label, rows) => {
        const runOne = r => {
            findBoundaries({ text: r.text }, model, bOut);
            for (let k = 0; k < bOut.count; k++) {
                const seg = bOut.segments[k];
                const scSeg = seg.scan;
                if (scSeg.letters === 0 || scSeg.script === 'other' || scSeg.script === 'kana' || scSeg.script === 'hangul') continue;
                if (scSeg.foreignScript > 0 && scSeg.foreignScript * 10 >= scSeg.letters) continue;
                if (scSeg.foreignCyr > 0) continue;
                if ((scSeg.foreignLat >= 2 && scSeg.foreignLat * 50 >= scSeg.latin) || (scSeg.foreignLat >= 1 && scSeg.letters < 20)) continue;
                if (!seg.hasScore) scoreScan(scSeg, model, undefined, seg.score);
                if (scSeg.letters >= 60 && seg.score.lang === 'en') queryBitset(scSeg, 'en', model, vOut);
            }
        };
        for (let w = 0; w < 5; w++) {
            for (let i = 0; i < rows.length; i++) runOne(rows[i]);
        }
        const times = new Float64Array(rows.length);
        for (let i = 0; i < rows.length; i++) {
            const t0 = performance.now();
            runOne(rows[i]);
            times[i] = (performance.now() - t0) * 1000;
        }
        times.sort();
        let sum = 0;
        for (let i = 0; i < times.length; i++) sum += times[i];
        const mean = sum / times.length;
        const p50 = pct(times, 0.5), p95 = pct(times, 0.95), p99 = pct(times, 0.99);
        console.log(`[bench v8-engine] ${label}: mean=${mean.toFixed(2)}us p50=${p50.toFixed(2)}us p95=${p95.toFixed(2)}us p99=${p99.toFixed(2)}us`);
        return { mean, p50, p95, p99 };
    };

    const wikiV8 = bench('wiki', wiki);
    const unkV8 = bench('unknown', unknown);
    const uiV8 = bench('ui', ui);
    const proseV8 = bench('prose', prose);

    // 若主仓库有 v2 权重，实测同机同数据对比 han2 加速比
    if (existsSync(v2DomainPath)) {
        const prevCwd = process.cwd();
        process.chdir('/Users/kaichen/workspace/FluentRead');
        return import('../../language/v2/pipeline.mjs').then(({ create }) => {
            try {
                const v2 = create({}, 'han2');
                const benchV2 = (label, rows, limit = 1000) => {
                    const sample = rows.slice(0, limit);
                    for (let i = 0; i < 50; i++) v2.predict({ text: sample[i].text, to: 'zh-Hans', sources: [] });
                    const times = new Float64Array(sample.length);
                    for (let i = 0; i < sample.length; i++) {
                        const t0 = performance.now();
                        v2.predict({ text: sample[i].text, to: 'zh-Hans', sources: [] });
                        times[i] = (performance.now() - t0) * 1000;
                    }
                    times.sort();
                    let sum = 0;
                    for (let i = 0; i < times.length; i++) sum += times[i];
                    const mean = sum / times.length;
                    const p50 = pct(times, 0.5), p95 = pct(times, 0.95), p99 = pct(times, 0.99);
                    console.log(`[bench v2-han2]   ${label}: mean=${mean.toFixed(2)}us p50=${p50.toFixed(2)}us p95=${p95.toFixed(2)}us p99=${p99.toFixed(2)}us`);
                    return { mean, p50, p95, p99 };
                };
                const wikiV2 = benchV2('wiki', wiki, 1000);
                const unkV2 = benchV2('unknown', unknown, 1000);
                const uiV2 = benchV2('ui', ui, 1000);
                const proseV2 = benchV2('prose', prose, 1000);
                console.log(`[speedup] wiki=${(wikiV2.mean / wikiV8.mean).toFixed(1)}x unknown=${(unkV2.mean / unkV8.mean).toFixed(1)}x ui=${(uiV2.mean / uiV8.mean).toFixed(1)}x prose=${(proseV2.mean / proseV8.mean).toFixed(1)}x`);
            } finally {
                process.chdir(prevCwd);
            }
        });
    }
});
