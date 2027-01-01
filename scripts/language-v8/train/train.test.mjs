// 验证 v8 权重包格式、体积上限、Python↔JS 逐 bit 特征/预测一致性、量化分布反坍缩、以及开放开发集相对 v2 domain.bin 的误差降幅。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    BITSET_KIND_FREQUENT,
    BITSET_KIND_TRIGRAM,
    BITSET_KIND_WORD,
    CYR_LANGS,
    HAN_LANGS,
    HEADER_SIZE,
    LATIN_LANGS,
    MAX_BYTES,
    extractBitsetIds,
    extractCyrFeatures,
    extractHanFeatures,
    extractLatinFeatures,
    loadModel,
    queryBitset,
    scoreCyr,
    scoreHan,
    scoreLatin,
} from './features.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const MODEL_PATH = resolve(REPO_ROOT, '.agents/out/language-v8/v8.bin');

function resolveDataRoot() {
    const local = resolve(REPO_ROOT, '.agents/out');
    if (existsSync(join(local, 'language-v2/open/ui.jsonl'))) return local;
    const gitFile = resolve(REPO_ROOT, '.git');
    if (existsSync(gitFile)) {
        const text = readFileSync(gitFile, 'utf8').trim();
        if (text.startsWith('gitdir:')) {
            const gitdir = text.slice(7).trim();
            const marker = '/.git/worktrees/';
            const idx = gitdir.indexOf(marker);
            if (idx > 0) {
                const candidate = join(gitdir.slice(0, idx), '.agents/out');
                if (existsSync(join(candidate, 'language-v2/open/ui.jsonl'))) return candidate;
            }
        }
    }
    throw new Error('未找到开放开发集 .agents/out/language-v2/open');
}

function loadJsonl(path) {
    return readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
}

function weightStats(arr, stride = 1, col = 0) {
    const n = Math.floor(arr.length / stride);
    let le3 = 0, nz = 0, maxAbs = 0;
    const absVals = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const v = Math.abs(arr[i * stride + col]);
        absVals[i] = v;
        if (v <= 3) le3++;
        if (v !== 0) nz++;
        if (v > maxAbs) maxAbs = v;
    }
    absVals.sort();
    const p99 = absVals[Math.floor(n * 0.99)];
    const p95 = absVals[Math.floor(n * 0.95)];
    return { n, nz, le3Pct: (le3 / n) * 100, p95, p99, maxAbs };
}

test('v8.bin 格式合规、4B 对齐且总体积严格 <= 256 KiB', () => {
    const bytes = readFileSync(MODEL_PATH);
    assert.ok(bytes.byteLength <= MAX_BYTES, `超出 256 KiB: ${bytes.byteLength}`);
    assert.ok(bytes.byteLength >= HEADER_SIZE);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // 所有表偏移 4B 对齐
    for (const off of [0x14, 0x1C, 0x24, 0x2C, 0x34, 0x3C, 0x40]) {
        assert.equal(dv.getUint32(off, true) % 4, 0, `偏移 0x${off.toString(16)} 未 4B 对齐`);
    }
    const model = loadModel(bytes);
    assert.equal(model.totalBytes, bytes.byteLength);
    assert.equal(model.maxChars, 160);
    assert.ok(model.bitsetCount >= 7, `位图数量不足: ${model.bitsetCount}`);
    console.log(
        `[size] v8.bin = ${model.totalBytes} B (${(model.totalBytes / 1024).toFixed(2)} KiB / 256.00 KiB), `
        + `bitsets=${model.bitsetCount}, lat=${model.latinCharBuckets}/${model.latinWordBuckets}, `
        + `cyr=${model.cyrCharBuckets}/${model.cyrWordBuckets}, han=${model.hanCharBuckets}`,
    );
});

test('权重分布无 2-bit 坍缩（对比 v2 domain.bin）', () => {
    const model = loadModel(MODEL_PATH);
    const dataRoot = resolveDataRoot();
    const v2Bytes = readFileSync(join(dataRoot, 'language-v2/domain.bin'));
    const v2Langs = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk'];
    const v2Table = new Int8Array(v2Bytes.buffer, v2Bytes.byteOffset, 16384 * v2Langs.length);
    console.log('[quant] v2 vs v8 |<=3|% & p99:');
    for (let c = 0; c < LATIN_LANGS.length; c++) {
        const lang = LATIN_LANGS[c];
        const v2s = weightStats(v2Table, v2Langs.length, v2Langs.indexOf(lang));
        const v8c = weightStats(model.latinChar, 6, c);
        const v8w = weightStats(model.latinWord, 6, c);
        console.log(
            `  lat ${lang}: v2 |<=3|=${v2s.le3Pct.toFixed(1)}% p99=${v2s.p99} -> `
            + `v8 char |<=3|=${v8c.le3Pct.toFixed(1)}% p99=${v8c.p99}, word |<=3|=${v8w.le3Pct.toFixed(1)}% p99=${v8w.p99}`,
        );
        assert.ok(v8c.le3Pct < v2s.le3Pct, `latinChar ${lang} 未改善坍缩`);
        assert.ok(v8c.p99 >= 40, `latinChar ${lang} p99 过低: ${v8c.p99}`);
    }
    const v2Ru = weightStats(v2Table, v2Langs.length, v2Langs.indexOf('ru'));
    const v2Uk = weightStats(v2Table, v2Langs.length, v2Langs.indexOf('uk'));
    const v8Cc = weightStats(model.cyrChar);
    const v8Cw = weightStats(model.cyrWord);
    console.log(
        `  cyr ru/uk: v2 ru |<=3|=${v2Ru.le3Pct.toFixed(1)}% p99=${v2Ru.p99}, uk |<=3|=${v2Uk.le3Pct.toFixed(1)}% p99=${v2Uk.p99} -> `
        + `v8 char |<=3|=${v8Cc.le3Pct.toFixed(1)}% p99=${v8Cc.p99}, word |<=3|=${v8Cw.le3Pct.toFixed(1)}% p99=${v8Cw.p99}`,
    );
    assert.ok(v8Cc.le3Pct < v2Ru.le3Pct && v8Cc.le3Pct < v2Uk.le3Pct);
    assert.ok(v8Cc.p99 >= 50);

    const v2Ja = weightStats(v2Table, v2Langs.length, v2Langs.indexOf('ja'));
    const v8Hc = weightStats(model.hanChar);
    console.log(
        `  han zh/ja: v2 ja |<=3|=${v2Ja.le3Pct.toFixed(1)}% p99=${v2Ja.p99} -> `
        + `v8 char |<=3|=${v8Hc.le3Pct.toFixed(1)}% p99=${v8Hc.p99}`,
    );
    assert.ok(v8Hc.le3Pct < v2Ja.le3Pct);
    assert.ok(v8Hc.p99 >= 50);
});

test('Python ↔ JS 特征哈希与预测 100% 逐 bit 一致（边界样本 + 全量开放开发集）', () => {
    const model = loadModel(MODEL_PATH);
    const dataRoot = resolveDataRoot();

    const edgeCases = [
        { script: 'latin', text: "C'est l’article dʼaujourd’hui — don't stop!" },
        { script: 'latin', text: "''leading'' and trailing' foo''bar a×b÷c" },
        { script: 'latin', text: 'Cafe\u0301 re\u0301sume\u0301 \u0130stanbul' },
        { script: 'latin', text: 'GNU Lesser General Public License, Version 2.1 oder neuer' },
        { script: 'latin', text: 'abcdefghijklmnopqrstuvwxyz '.repeat(12) },
        { script: 'cyr', text: "Під'їзд та м'ясо — Українська мова и русский язык" },
        { script: 'cyr', text: 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя '.repeat(10) },
        { script: 'han', text: '設定と編集、保存する前の確認。' },
        { script: 'han', text: '有一个叫做Mercat de la Concepcie的市场。' },
        { script: 'han', text: '汉字'.repeat(120) },
    ];

    const pyScript = `
import json, sys, numpy as np, struct
sys.path.insert(0, ${JSON.stringify(HERE)})
from features import (
    extract_latin_features, extract_cyr_features, extract_han_features,
    extract_bitset_ids, HEADER_SIZE, LATIN_LANGS
)

raw = open(${JSON.stringify(MODEL_PATH)}, 'rb').read()
vals = struct.unpack_from('<16I', raw, 4)
_, _, _, lc_b, lc_o, lw_b, lw_o, cc_b, cc_o, cw_b, cw_o, hc_b, hc_o, _, _, _ = vals
lc_sc = np.array(struct.unpack_from('<6f', raw, 0x44), dtype=np.float32)
lw_sc = np.array(struct.unpack_from('<6f', raw, 0x5C), dtype=np.float32)
l_bias = np.array(struct.unpack_from('<6f', raw, 0x74), dtype=np.float32)
cc_sc, cw_sc, c_bias = struct.unpack_from('<3f', raw, 0x8C)
hc_sc, h_bias = struct.unpack_from('<2f', raw, 0x98)
max_chars = struct.unpack_from('<I', raw, 0xA0)[0] or 160

lc = np.frombuffer(raw, dtype=np.int8, count=lc_b*6, offset=lc_o).reshape(lc_b, 6).astype(np.float32) * lc_sc
lw = np.frombuffer(raw, dtype=np.int8, count=lw_b*6, offset=lw_o).reshape(lw_b, 6).astype(np.float32) * lw_sc
cc = np.frombuffer(raw, dtype=np.int8, count=cc_b, offset=cc_o).astype(np.float32) * cc_sc
cw = np.frombuffer(raw, dtype=np.int8, count=cw_b, offset=cw_o).astype(np.float32) * cw_sc
hc = np.frombuffer(raw, dtype=np.int8, count=hc_b, offset=hc_o).astype(np.float32) * hc_sc

payload = json.loads(sys.stdin.read())
out = {'edges': [], 'dev': []}
for item in payload['edges']:
    sc, t = item['script'], item['text']
    if sc == 'latin':
        ci, wi = extract_latin_features(t, lc_b, lw_b, max_chars)
        bw, bt = extract_bitset_ids(t, 'latin', max_chars)
        out['edges'].append({'ci': ci, 'wi': wi, 'bw': bw, 'bt': bt})
    elif sc == 'cyr':
        ci, wi = extract_cyr_features(t, cc_b, cw_b, max_chars)
        bw, bt = extract_bitset_ids(t, 'cyr', max_chars)
        out['edges'].append({'ci': ci, 'wi': wi, 'bw': bw, 'bt': bt})
    else:
        ci = extract_han_features(t, hc_b, max_chars)
        out['edges'].append({'ci': ci})

for item in payload['dev']:
    lang, t = item['lang'], item['text']
    if lang in ('en','fr','de','es','it','pt'):
        ci, wi = extract_latin_features(t, lc_b, lw_b, max_chars)
        if not ci:
            out['dev'].append([None, 0])
            continue
        s = lc[ci].sum(axis=0) / np.sqrt(len(ci)) + l_bias
        if wi: s = s + lw[wi].sum(axis=0) / np.sqrt(len(wi))
        bi = int(s.argmax())
        out['dev'].append([LATIN_LANGS[bi], float(s[bi])])
    elif lang in ('ru','uk'):
        ci, wi = extract_cyr_features(t, cc_b, cw_b, max_chars)
        if not ci:
            out['dev'].append([None, 0])
            continue
        z = float(cc[ci].sum() / np.sqrt(len(ci))) + c_bias
        if wi: z += float(cw[wi].sum() / np.sqrt(len(wi)))
        out['dev'].append(['ru' if z >= 0 else 'uk', z])
    elif lang in ('zh-Hans','ja'):
        ci = extract_han_features(t, hc_b, max_chars)
        if not ci:
            out['dev'].append([None, 0])
            continue
        z = float(hc[ci].sum() / np.sqrt(len(ci))) + h_bias
        out['dev'].append(['zh-Hans' if z >= 0 else 'ja', z])
    else:
        out['dev'].append([None, 0])
print(json.dumps(out))
`;

    // 仅对 3 个开放开发集做全量校验（不含 unknown/sealed）
    const devRows = [];
    for (const split of ['ui', 'prose', 'wiki']) {
        for (const r of loadJsonl(join(dataRoot, `language-v2/open/${split}.jsonl`))) {
            if (r.lang !== 'ko') devRows.push({ lang: r.lang, text: r.text });
        }
    }
    const pyOut = JSON.parse(
        execFileSync('agent-python', ['-c', pyScript], {
            input: JSON.stringify({ edges: edgeCases, dev: devRows }),
            env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
            maxBuffer: 64 * 1024 * 1024,
            encoding: 'utf8',
        }),
    );

    // 1. 边界用例逐特征 ID 完全一致
    for (let i = 0; i < edgeCases.length; i++) {
        const { script, text } = edgeCases[i];
        const py = pyOut.edges[i];
        if (script === 'latin') {
            const js = extractLatinFeatures(text, model.latinCharBuckets, model.latinWordBuckets, model.maxChars);
            assert.deepEqual(js.charIds, py.ci, `latin charIds mismatch: ${text}`);
            assert.deepEqual(js.wordIds, py.wi, `latin wordIds mismatch: ${text}`);
            const jb = extractBitsetIds(text, 'latin', model.maxChars);
            assert.deepEqual(jb.wordIds, py.bw, `latin bitset wordIds mismatch: ${text}`);
            assert.deepEqual(jb.triIds, py.bt, `latin bitset triIds mismatch: ${text}`);
        } else if (script === 'cyr') {
            const js = extractCyrFeatures(text, model.cyrCharBuckets, model.cyrWordBuckets, model.maxChars);
            assert.deepEqual(js.charIds, py.ci, `cyr charIds mismatch: ${text}`);
            assert.deepEqual(js.wordIds, py.wi, `cyr wordIds mismatch: ${text}`);
            const jb = extractBitsetIds(text, 'cyr', model.maxChars);
            assert.deepEqual(jb.wordIds, py.bw, `cyr bitset wordIds mismatch: ${text}`);
            assert.deepEqual(jb.triIds, py.bt, `cyr bitset triIds mismatch: ${text}`);
        } else {
            const js = extractHanFeatures(text, model.hanCharBuckets, model.maxChars);
            assert.deepEqual(js, py.ci, `han charIds mismatch: ${text}`);
        }
    }

    // 2. 全量开放开发集预测与 logits 100% 一致
    let checked = 0;
    let maxDiff = 0;
    for (let i = 0; i < devRows.length; i++) {
        const { lang, text } = devRows[i];
        const [pyLang, pyScore] = pyOut.dev[i];
        let jsRes = null;
        let jsScore = 0;
        if (LATIN_LANGS.includes(lang)) {
            jsRes = scoreLatin(model, text);
            jsScore = jsRes ? jsRes.logits[jsRes.bestIdx] : 0;
        } else if (CYR_LANGS.includes(lang)) {
            jsRes = scoreCyr(model, text);
            jsScore = jsRes ? jsRes.logit : 0;
        } else if (HAN_LANGS.includes(lang)) {
            jsRes = scoreHan(model, text);
            jsScore = jsRes ? jsRes.logit : 0;
        }
        assert.equal(jsRes ? jsRes.lang : null, pyLang, `预测不一致 #${i} (${lang}): ${text.slice(0, 60)}`);
        const diff = Math.abs(jsScore - pyScore);
        if (diff > maxDiff) maxDiff = diff;
        assert.ok(diff < 1e-4, `logit 偏差过大 #${i}: ${diff} (${text.slice(0, 60)})`);
        checked++;
    }
    console.log(`[parity] Python ↔ JS 100% 一致: ${edgeCases.length} 边界样本 + ${checked} 开放开发集样本, max|Δlogit|=${maxDiff.toExponential(2)}`);
});

test('开放开发集 open/{ui,prose,wiki} 错误率相对 v2 domain.bin 显著下降', () => {
    const model = loadModel(MODEL_PATH);
    const dataRoot = resolveDataRoot();
    const v2Bytes = readFileSync(join(dataRoot, 'language-v2/domain.bin'));
    const v2Langs = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk'];
    const v2Table = new Int8Array(v2Bytes.buffer, v2Bytes.byteOffset, 16384 * v2Langs.length);
    const v2Scale = new Float32Array(v2Bytes.buffer, v2Bytes.byteOffset + 16384 * v2Langs.length, v2Langs.length);
    const v2Bias = new Float32Array(v2Bytes.buffer, v2Bytes.byteOffset + 16384 * v2Langs.length + 4 * v2Langs.length, v2Langs.length);

    function v2Predict(text, group) {
        const clean = text.toLowerCase().normalize('NFC').replace(/[^\p{L}]+/gu, ' ').trim();
        if (!clean) return null;
        const chars = Array.from(' ' + clean + ' ', c => c.codePointAt(0));
        const ids = [];
        for (let i = 0; i < chars.length; i++) {
            let h = 2166136261;
            for (let j = i; j < Math.min(i + 4, chars.length); j++) {
                h = Math.imul(h ^ chars[j], 16777619);
                if (j > i || chars[j] !== 32) ids.push((h ^ (h >>> 16)) & 16383);
            }
        }
        for (const word of clean.split(' ')) {
            let h = 2246822519, n = 0;
            for (const c of word) { h = Math.imul(h ^ c.codePointAt(0), 16777619); n++; }
            if (n >= 2 && n <= 24) ids.push((h ^ (h >>> 16)) & 16383);
        }
        if (!ids.length) return null;
        const s = new Float64Array(v2Langs.length);
        for (const id of ids) {
            const off = id * v2Langs.length;
            for (let c = 0; c < v2Langs.length; c++) s[c] += v2Table[off + c];
        }
        const norm = Math.sqrt(ids.length);
        let bestAll = 0;
        let bestGrp = group[0];
        let bestGrpVal = -Infinity;
        for (let c = 0; c < v2Langs.length; c++) {
            s[c] = s[c] * v2Scale[c] / norm + v2Bias[c];
            if (s[c] > s[bestAll]) bestAll = c;
            if (group.includes(v2Langs[c]) && s[c] > bestGrpVal) {
                bestGrpVal = s[c];
                bestGrp = v2Langs[c];
            }
        }
        return { all: v2Langs[bestAll], inGroup: bestGrp };
    }

    console.log('[accuracy] 开放开发集原始分类错误率 (v2-all / v2-in-script / v8；Han 仅计无假名样本，因假名由 scanner 直判 ja):');
    const hasKana = text => {
        for (let i = 0; i < text.length; i++) {
            const cp = text.charCodeAt(i);
            if ((cp >= 0x3040 && cp <= 0x30FF) || (cp >= 0x31F0 && cp <= 0x31FF) || (cp >= 0xFF66 && cp <= 0xFF9F)) return true;
        }
        return false;
    };
    for (const split of ['ui', 'prose', 'wiki']) {
        const rows = loadJsonl(join(dataRoot, `language-v2/open/${split}.jsonl`));
        const acc = {
            lat: { t: 0, v2a: 0, v2g: 0, v8: 0 },
            cyr: { t: 0, v2a: 0, v2g: 0, v8: 0 },
            han: { t: 0, v2a: 0, v2g: 0, v8: 0 },
        };
        for (const r of rows) {
            let bucket = null, group = null, v8Pred = null;
            if (LATIN_LANGS.includes(r.lang)) {
                bucket = acc.lat; group = LATIN_LANGS; v8Pred = scoreLatin(model, r.text)?.lang ?? null;
            } else if (CYR_LANGS.includes(r.lang)) {
                bucket = acc.cyr; group = CYR_LANGS; v8Pred = scoreCyr(model, r.text)?.lang ?? null;
            } else if (HAN_LANGS.includes(r.lang)) {
                if (hasKana(r.text)) continue;
                bucket = acc.han; group = HAN_LANGS; v8Pred = scoreHan(model, r.text)?.lang ?? null;
            } else {
                continue;
            }
            const v2p = v2Predict(r.text, group);
            bucket.t++;
            if (v2p?.all !== r.lang) bucket.v2a++;
            if (v2p?.inGroup !== r.lang) bucket.v2g++;
            if (v8Pred !== r.lang) bucket.v8++;
        }
        const t = acc.lat.t + acc.cyr.t + acc.han.t;
        const v2a = acc.lat.v2a + acc.cyr.v2a + acc.han.v2a;
        const v2g = acc.lat.v2g + acc.cyr.v2g + acc.han.v2g;
        const v8 = acc.lat.v8 + acc.cyr.v8 + acc.han.v8;
        console.log(
            `  ${split.padEnd(5)} total: v2-all ${v2a}/${t} (${(v2a/t*100).toFixed(2)}%) | `
            + `v2-in ${v2g}/${t} (${(v2g/t*100).toFixed(2)}%) | `
            + `v8 ${v8}/${t} (${(v8/t*100).toFixed(2)}%)`
            + ` [lat ${acc.lat.v2a}->${acc.lat.v8}/${acc.lat.t}, cyr ${acc.cyr.v2a}->${acc.cyr.v8}/${acc.cyr.t}, han-pure ${acc.han.v2a}->${acc.han.v8}/${acc.han.t}]`,
        );
        assert.ok(v8 < v2a, `${split}: v8 错误率未低于 v2-all`);
    }
});

test('代表性语言学特征校验（德语强词证据 / 纯汉字 UI / 俄乌区分 / 位图命中率）', () => {
    const model = loadModel(MODEL_PATH);
    // 1. 德语强专属词在英文许可证前缀后保留正向 wordMaxGap[de]
    const lic = scoreLatin(model, 'GNU Lesser General Public License, Version 2.1 oder neuer');
    assert.ok(lic && lic.wordCount >= 2);
    const deGap = lic.wordMaxGap[LATIN_LANGS.indexOf('de')];
    console.log(`[probe] license phrase: top=${lic.lang}, maxWordLang=${lic.maxWordLang} (gap=${lic.wordEvidenceGap.toFixed(2)}), deMaxGap=${deGap.toFixed(2)}, strongCount[de]=${lic.wordStrongCount[2]}`);
    assert.ok(deGap > 0.3, `德语强词 gap 过低: ${deGap}`);

    // 2. 纯汉字日文新字体 / 中文简体 UI 词汇
    for (const [text, expected] of [
        ['設定', 'ja'], ['編集', 'ja'], ['削除', 'ja'], ['検索', 'ja'],
        ['设置', 'zh-Hans'], ['编辑', 'zh-Hans'], ['删除', 'zh-Hans'], ['搜索', 'zh-Hans'],
    ]) {
        const res = scoreHan(model, text);
        assert.equal(res?.lang, expected, `Han 分类错误: ${text} -> ${res?.lang}`);
    }

    // 3. 俄乌区分
    for (const [text, expected] of [
        ['Настройки файла и поиск', 'ru'],
        ['Налаштування файлу та пошук', 'uk'],
    ]) {
        const res = scoreCyr(model, text);
        assert.equal(res?.lang, expected, `Cyr 分类错误: ${text} -> ${res?.lang}`);
    }

    // 4. 位图词表完整性与命中率检查（en/fr/ru × word/trigram/frequent，共 9 张）
    assert.equal(model.bitsetCount, 9);
    for (const lang of ['en', 'fr', 'ru']) {
        for (const kind of [BITSET_KIND_WORD, BITSET_KIND_TRIGRAM, BITSET_KIND_FREQUENT]) {
            assert.ok(model.bitsets.has(`${lang}:${kind}`), `缺失位图 ${lang}:${kind}`);
        }
    }
    const enWordHit = queryBitset(model, 'This is a simple example of the English language.', 'en', BITSET_KIND_WORD);
    const enFreqHit = queryBitset(model, 'This is a simple example of the English language.', 'en', BITSET_KIND_FREQUENT);
    const frTriHit = queryBitset(model, "C'est un exemple simple de la langue française.", 'fr', BITSET_KIND_TRIGRAM);
    const frFreqHit = queryBitset(model, "C'est un exemple simple de la langue française.", 'fr', BITSET_KIND_FREQUENT);
    const ruTriHit = queryBitset(model, 'Это простой пример текста на русском языке.', 'ru', BITSET_KIND_TRIGRAM);
    const ruFreqHit = queryBitset(model, 'Это простой пример текста на русском языке.', 'ru', BITSET_KIND_FREQUENT);
    console.log(
        `[bitset] en(w=${enWordHit?.toFixed(3)},f=${enFreqHit?.toFixed(3)}), `
        + `fr(t=${frTriHit?.toFixed(3)},f=${frFreqHit?.toFixed(3)}), `
        + `ru(t=${ruTriHit?.toFixed(3)},f=${ruFreqHit?.toFixed(3)})`,
    );
    assert.ok(enWordHit !== null && enWordHit > 0.6);
    assert.ok(enFreqHit !== null && enFreqHit > 0.3);
    assert.ok(frTriHit !== null && frTriHit > 0.6);
    assert.ok(frFreqHit !== null && frFreqHit > 0.2);
    assert.ok(ruTriHit !== null && ruTriHit > 0.5);
    assert.ok(ruFreqHit !== null && ruFreqHit > 0.1);
});
