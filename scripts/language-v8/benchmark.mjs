// scripts/language-v8 开放集校准与端到端全量 Benchmark。
// 严禁读取任何 sealed/ 盲测数据：仅使用 .agents/out/language-v2/open/*、v1 regression() 320 固定回归与 v1 development()。

import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { baseline, development, grade, production } from '../language/evaluate.mjs';
import { regression } from '../language/generator.mjs';
import { create as createV1 } from '../language/decision.mjs';
import { create as createV2 } from '../language/v2/pipeline.mjs';
import { primary, suites } from '../language/v2/banks.mjs';
import { createScanResult, scanText } from './engine/scanner.mjs';
import { createScoreResult, scoreScan } from './engine/scorer.mjs';
import { createVocabResult, queryBitset } from './engine/bitset-vocab.mjs';
import { calibrateAll } from './decision/calibrate.mjs';
import { DEFAULT_PARAMS, LATIN_LANGS, CYR_LANGS, HAN_LANGS, mergeParams } from './decision/rules.mjs';
import { DEFAULT_CALIBRATED_PATH, MAX_TOTAL_BYTES } from './contract.mjs';
import { createPipeline, resolveWeightPath } from './pipeline.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

function assertOpenOnly(filePath) {
    if (filePath && /(?:^|\/)sealed(?:\/|$)/i.test(filePath)) {
        throw new Error('安全拦截：严禁触碰 sealed/ 路径: ' + filePath);
    }
}

function cloneStats(s) {
    return {
        letters: s.letters,
        latin: s.latin,
        cyr: s.cyr,
        han: s.han,
        kana: s.kana,
        hangul: s.hangul,
        foreignScript: s.foreignScript,
        foreignLat: s.foreignLat,
        foreignCyr: s.foreignCyr,
        ruUnique: s.ruUnique,
        ukUnique: s.ukUnique,
        wordCount: s.wordCount,
        latinWords: s.latinWords,
        hasCantonese: s.hasCantonese,
        hasClassicalZh: s.hasClassicalZh,
        hasModernZh: s.hasModernZh,
        hasApostrophe: s.hasApostrophe,
        hasCombining: s.hasCombining,
        script: s.script,
    };
}

function cloneScore(sr) {
    return {
        script: sr.script,
        langs: sr.langs,
        logits: Array.from(sr.logits.slice(0, sr.logitsCount)),
        logitsCount: sr.logitsCount,
        lang: sr.lang,
        bestIdx: sr.bestIdx,
        secondIdx: sr.secondIdx,
        margin: sr.margin,
        featureCount: sr.featureCount,
        scoredChars: sr.scoredChars,
        maxWordLang: sr.maxWordLang,
        maxWordScore: sr.maxWordScore,
        wordEvidenceGap: sr.wordEvidenceGap,
        wordMaxGap: Array.from(sr.wordMaxGap),
        wordStrongCount: Array.from(sr.wordStrongCount),
    };
}

function cloneVocab(v) {
    if (!v) return null;
    return {
        words: v.words,
        grams: v.grams,
        frequent: v.frequent,
        wordCount: v.wordCount,
        gramCount: v.gramCount,
    };
}

/** 仅在开放开发集 (open/{ui,prose,wiki,unknown}) 上运行分字系温度与动作分差校准。 */
export function calibrateOnOpen(openSuites, weightPath, outPath, maxMissedRate = 0.0045) {
    assertOpenOnly(weightPath);
    assertOpenOnly(outPath);
    const pipe = createPipeline({ weights: weightPath, params: DEFAULT_PARAMS });
    const model = pipe.model;
    const maxChars = model.maxChars ?? 160;
    const scanOut = createScanResult();
    const scoreOut = createScoreResult();
    const vocabOut = createVocabResult();

    const tempSamples = { latin: [], cyrillic: [], han: [] };
    const decisionSamples = { latin: [], cyrillic: [], han: [] };

    const scriptLangMap = {
        latin: LATIN_LANGS,
        cyrillic: CYR_LANGS,
        han: HAN_LANGS,
    };

    for (const src of ['ui', 'prose', 'wiki', 'unknown']) {
        const rows = openSuites[src];
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (row.expected.length !== 1) continue;
            const { text, to, sources, page, local } = row.input;
            const exp = row.expected[0];
            const sc = scanText(text, 0, text.length, scanOut, maxChars);
            if (sc.letters === 0) continue;

            // 判断该样本所属的 MoE 专家字系（与 rules.mjs 一致）
            let script = null;
            if (sc.script === 'latin') script = 'latin';
            else if (sc.script === 'cyrillic') script = 'cyrillic';
            else if (sc.script === 'han' && sc.kana === 0 && sc.hangul === 0) script = 'han';
            else if (sc.latin > 0 && sc.han === 0 && sc.kana === 0 && sc.hangul === 0 && sc.cyr === 0) script = 'latin';
            if (!script) continue;

            const sr = scoreScan(sc, model, script, scoreOut);
            if (!sr.logitsCount) continue;

            const langs = scriptLangMap[script];
            const labelIdx = langs.indexOf(exp.lang);
            if (labelIdx >= 0 && src !== 'unknown' && sc.foreignScript === 0 && sc.foreignLat === 0 && sc.foreignCyr === 0) {
                tempSamples[script].push({
                    logits: Array.from(sr.logits.slice(0, sr.logitsCount)),
                    labelIdx,
                });
            }

            // 决策阈值（shortGapTarget/shortGapSource/minProbSkip）仅作用于短/中文本 (n < longMinLen)，
            // 长段落不参与短句阈值网格过滤，避免被固定长段误差阻塞短句阈值优化。
            const longMinLen = DEFAULT_PARAMS[script]?.longMinLen ?? 60;
            if (sc.letters < longMinLen) {
                decisionSamples[script].push({
                    source: src,
                    script,
                    stats: cloneStats(sc),
                    scored: cloneScore(sr),
                    vocab: null,
                    policy: { to, sources, page, local },
                    text,
                    action: exp.action,
                    expectedSend: exp.action === 'translate',
                });
            }
        }
    }

    const result = calibrateAll({ tempSamples, decisionSamples }, { maxMissedRate });
    if (outPath) {
        writeFileSync(resolve(REPO_ROOT, outPath), JSON.stringify(result.params, null, 2) + '\n', 'utf8');
    }
    return result;
}

/** 精确评测单个模型在指定数据集上的准确率与延迟 (mean / p50 / p95 / p99 us)。 */
export function evalSuite(rows, model) {
    const n = rows.length;
    if (!n) throw new Error('空测试集');

    // 对称预热（最多 200 条）
    const warm = Math.min(200, n);
    for (let i = 0; i < warm; i++) {
        model.predict(rows[i].input);
    }

    const elapsed = new Float64Array(n);
    const total = {
        cases: 0, correct: 0, nnCalls: 0, routed: 0,
        translate: 0, target: 0, excluded: 0,
        missed: 0, redundant: 0, outside: 0,
    };

    for (let i = 0; i < n; i++) {
        const row = rows[i];
        const t0 = performance.now();
        const pred = model.predict(row.input);
        elapsed[i] = (performance.now() - t0) * 1000;

        const sc = grade(row, pred);
        total.cases += sc.cases;
        total.correct += sc.correct;
        total.nnCalls += sc.nnCalls;
        total.routed += sc.routed;
        total.translate += sc.translate;
        total.target += sc.target;
        total.excluded += sc.excluded;
        total.missed += sc.missed;
        total.redundant += sc.redundant;
        total.outside += sc.outside;
    }

    let sum = 0;
    for (let i = 0; i < n; i++) sum += elapsed[i];
    const mean = sum / n;
    elapsed.sort();
    const pct = p => +elapsed[Math.min(n - 1, Math.ceil(p * n) - 1)].toFixed(3);

    return {
        ...total,
        correctRate: +(total.correct / total.cases * 100).toFixed(3),
        missedRate: total.translate ? +(total.missed / total.translate * 100).toFixed(3) : 0,
        redundantRate: total.target ? +(total.redundant / total.target * 100).toFixed(3) : 0,
        outsideRate: total.excluded ? +(total.outside / total.excluded * 100).toFixed(3) : 0,
        latencyUs: {
            mean: +mean.toFixed(3),
            p50: pct(0.50),
            p95: pct(0.95),
            p99: pct(0.99),
        },
    };
}

export async function runBenchmark(options = {}) {
    const weightPath = resolveWeightPath(options.weights);
    assertOpenOnly(weightPath);
    const weightBytes = statSync(weightPath).size;
    assert.ok(weightBytes <= MAX_TOTAL_BYTES, `v8.bin 超过 256 KiB 上限: ${weightBytes} B`);

    const openSuites = await suites('open');
    const reg320 = Array.from(regression());
    const v1Dev = development();

    let calReport = null;
    if (options.calibrate) {
        const cal = calibrateOnOpen(
            openSuites,
            weightPath,
            options.calibratedOut ?? DEFAULT_CALIBRATED_PATH,
            options.maxMissedRate ?? 0.0045,
        );
        calReport = cal.report;
    }

    const calibratedFile = resolve(REPO_ROOT, options.calibratedOut ?? DEFAULT_CALIBRATED_PATH);
    const calibratedBytes = existsSync(calibratedFile) ? statSync(calibratedFile).size : 0;

    const api = await production('utils/common.ts');
    const models = {
        B0: baseline(api),
        v1: createV1(api, 'blend-2-0'),
        v2: createV2(api, 'han2'),
        v8: createPipeline({
            weights: weightPath,
            params: options.params ?? (existsSync(calibratedFile) ? calibratedFile : DEFAULT_PARAMS),
        }),
    };

    const allSuites = {
        ...openSuites,
        'v1-reg320': reg320,
        'v1-dev': v1Dev,
    };

    const results = {};
    const suiteOrder = [...primary, 'flat', 'v1-reg320', 'v1-dev'];
    for (const suiteName of suiteOrder) {
        const rows = allSuites[suiteName];
        results[suiteName] = {};
        for (const [modelName, runner] of Object.entries(models)) {
            results[suiteName][modelName] = evalSuite(rows, runner);
        }
    }

    // 汇总 5 主组宏平均与相对加速比
    const macro = {};
    for (const modelName of Object.keys(models)) {
        const prim = primary.map(k => results[k][modelName]);
        macro[modelName] = {
            correctRate: +(prim.reduce((s, r) => s + r.correct / r.cases, 0) / prim.length * 100).toFixed(3),
            totalMissed: prim.reduce((s, r) => s + r.missed, 0),
            totalTranslate: prim.reduce((s, r) => s + r.translate, 0),
            totalRedundant: prim.reduce((s, r) => s + r.redundant, 0),
            totalTarget: prim.reduce((s, r) => s + r.target, 0),
            totalOutside: prim.reduce((s, r) => s + r.outside, 0),
            totalExcluded: prim.reduce((s, r) => s + r.excluded, 0),
            meanLatencyUs: +(prim.reduce((s, r) => s + r.latencyUs.mean, 0) / prim.length).toFixed(3),
        };
    }

    const speedups = {};
    for (const suiteName of suiteOrder) {
        const r = results[suiteName];
        speedups[suiteName] = {
            vsB0Mean: +(r.B0.latencyUs.mean / r.v8.latencyUs.mean).toFixed(2),
            vsV2Mean: +(r.v2.latencyUs.mean / r.v8.latencyUs.mean).toFixed(2),
            vsV2P99: +(r.v2.latencyUs.p99 / r.v8.latencyUs.p99).toFixed(2),
        };
    }

    return {
        node: process.version,
        weights: {
            v8BinPath: weightPath,
            v8BinBytes: weightBytes,
            v8BinKiB: +(weightBytes / 1024).toFixed(2),
            calibratedBytes,
            totalBytes: weightBytes + calibratedBytes,
            within256KiB: weightBytes <= MAX_TOTAL_BYTES,
        },
        calReport,
        suiteOrder,
        results,
        macro,
        speedups,
    };
}

function formatTable(report) {
    const lines = [];
    lines.push(`=== language-v8 开放集端到端 Benchmark (Node ${report.node}) ===`);
    lines.push(`权重: v8.bin = ${report.weights.v8BinBytes} B (${report.weights.v8BinKiB} KiB <= 256 KiB), calibrated.json = ${report.weights.calibratedBytes} B`);
    lines.push('');
    lines.push('| 套件 | 模型 | 整例正确率 | 漏译 missed | 同语多送 redundant | 范围外 outside | mean(us) | p50(us) | p95(us) | p99(us) |');
    lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const suite of report.suiteOrder) {
        for (const m of ['B0', 'v1', 'v2', 'v8']) {
            const r = report.results[suite][m];
            const missed = `${r.missed}/${r.translate} (${r.missedRate}%)`;
            const red = r.target ? `${r.redundant}/${r.target} (${r.redundantRate}%)` : '0/0';
            const out = r.excluded ? `${r.outside}/${r.excluded} (${r.outsideRate}%)` : '0/0';
            lines.push(`| ${suite} | ${m} | ${r.correctRate}% | ${missed} | ${red} | ${out} | ${r.latencyUs.mean} | ${r.latencyUs.p50} | ${r.latencyUs.p95} | ${r.latencyUs.p99} |`);
        }
    }
    lines.push('');
    lines.push('--- 5 主组宏平均 ---');
    for (const m of ['B0', 'v1', 'v2', 'v8']) {
        const mc = report.macro[m];
        lines.push(`${m}: macro=${mc.correctRate}% | missed=${mc.totalMissed}/${mc.totalTranslate} | redundant=${mc.totalRedundant}/${mc.totalTarget} | outside=${mc.totalOutside}/${mc.totalExcluded} | avgMean=${mc.meanLatencyUs}us`);
    }
    lines.push('');
    lines.push('--- v8 加速比 (mean / p99) ---');
    for (const suite of report.suiteOrder) {
        const s = report.speedups[suite];
        lines.push(`${suite}: vs B0 mean=${s.vsB0Mean}x | vs v2(han2) mean=${s.vsV2Mean}x, p99=${s.vsV2P99}x`);
    }
    return lines.join('\n');
}

function parseArgs(argv) {
    const opts = { calibrate: false };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--calibrate') opts.calibrate = true;
        else if (argv[i] === '--weights' && argv[i + 1]) opts.weights = argv[++i];
        else if (argv[i] === '--json' && argv[i + 1]) opts.jsonOut = argv[++i];
        else if (argv[i] === '--max-missed' && argv[i + 1]) opts.maxMissedRate = Number(argv[++i]);
    }
    return opts;
}

if (import.meta.main) {
    const opts = parseArgs(process.argv.slice(2));
    const report = await runBenchmark(opts);
    console.log(formatTable(report));
    if (opts.jsonOut) {
        assertOpenOnly(opts.jsonOut);
        writeFileSync(resolve(REPO_ROOT, opts.jsonOut), JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
}
