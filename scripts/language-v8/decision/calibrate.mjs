// language-v8 分字系概率校准与动作门槛拟合模块（仅使用开放开发集，严禁读取 sealed/）。
// 提供：
// 1. fitTemperature(samples)：最小化 NLL 的分字系温度缩放（Temperature Scaling）
// 2. computeEce(samples, temperature)：期望校准误差（ECE）诊断
// 3. fitScriptThresholds(samples, script, temperature, opts)：满足各来源漏译 < 0.5% 下最小化同语多送
// 4. calibrateAll(samples, opts)：分字系独立拟合完整参数对象（兼容 rules.mjs 的 mergeParams）

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    DEFAULT_PARAMS,
    calibratedSoftmax,
    decide,
    mergeParams,
} from './rules.mjs';

function assertOpenPath(filePath) {
    if (!filePath) return;
    if (/(?:^|\/)sealed(?:\/|$)/i.test(filePath)) {
        throw new Error('安全拦截：calibrate.mjs 严禁读取或写入 sealed/ 盲测路径: ' + filePath);
    }
}

/**
 * 计算给定温度下的平均负对数似然（NLL）。
 */
export function computeNll(samples, temperature) {
    if (!samples.length) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
        const { logits, labelIdx } = samples[i];
        const probs = calibratedSoftmax(logits, temperature);
        const p = Math.max(probs[labelIdx], 1e-12);
        sum -= Math.log(p);
    }
    return sum / samples.length;
}

/**
 * 计算期望校准误差（Expected Calibration Error, ECE）。
 */
export function computeEce(samples, temperature, bins = 10) {
    if (!samples.length) return 0;
    const count = new Float64Array(bins);
    const confSum = new Float64Array(bins);
    const accSum = new Float64Array(bins);

    for (let i = 0; i < samples.length; i++) {
        const { logits, labelIdx } = samples[i];
        const probs = calibratedSoftmax(logits, temperature);
        let bestIdx = 0;
        for (let k = 1; k < probs.length; k++) {
            if (probs[k] > probs[bestIdx]) bestIdx = k;
        }
        const conf = probs[bestIdx];
        const b = Math.min(bins - 1, Math.floor(conf * bins));
        count[b]++;
        confSum[b] += conf;
        if (bestIdx === labelIdx) accSum[b]++;
    }

    let ece = 0;
    const n = samples.length;
    for (let b = 0; b < bins; b++) {
        if (count[b] > 0) {
            ece += (count[b] / n) * Math.abs(accSum[b] / count[b] - confSum[b] / count[b]);
        }
    }
    return ece;
}

/**
 * 通过对数网格粗搜 + 黄金分割精搜拟合最优温度 T（最小化 NLL）。
 */
export function fitTemperature(samples, options = {}) {
    const minT = options.minT ?? 0.2;
    const maxT = options.maxT ?? 8.0;
    if (samples.length < 10) {
        return {
            temperature: 1.0,
            nllBefore: computeNll(samples, 1.0),
            nllAfter: computeNll(samples, 1.0),
            eceBefore: computeEce(samples, 1.0),
            eceAfter: computeEce(samples, 1.0),
        };
    }

    // 粗网格（log 空间 25 点）避免局部震荡
    let bestT = 1.0;
    let bestNll = Infinity;
    const steps = 24;
    const logMin = Math.log(minT);
    const logMax = Math.log(maxT);
    for (let i = 0; i <= steps; i++) {
        const t = Math.exp(logMin + (logMax - logMin) * (i / steps));
        const nll = computeNll(samples, t);
        if (nll < bestNll) {
            bestNll = nll;
            bestT = t;
        }
    }

    // 黄金分割精搜
    const phi = (Math.sqrt(5) - 1) / 2;
    let a = Math.max(logMin, Math.log(bestT) - (logMax - logMin) / steps);
    let b = Math.min(logMax, Math.log(bestT) + (logMax - logMin) / steps);
    let c = b - phi * (b - a);
    let d = a + phi * (b - a);
    let fc = computeNll(samples, Math.exp(c));
    let fd = computeNll(samples, Math.exp(d));

    for (let iter = 0; iter < 30; iter++) {
        if (fc < fd) {
            b = d;
            d = c;
            fd = fc;
            c = b - phi * (b - a);
            fc = computeNll(samples, Math.exp(c));
        } else {
            a = c;
            c = d;
            fc = fd;
            d = a + phi * (b - a);
            fd = computeNll(samples, Math.exp(d));
        }
    }

    const optT = +Math.exp((a + b) / 2).toFixed(4);
    const nllBefore = computeNll(samples, 1.0);
    const nllAfter = computeNll(samples, optT);
    const eceBefore = computeEce(samples, 1.0);
    const eceAfter = computeEce(samples, optT);

    // 若校准未明显降低 NLL，则回退 1.0
    if (nllAfter > nllBefore + 1e-6) {
        return { temperature: 1.0, nllBefore, nllAfter: nllBefore, eceBefore, eceAfter: eceBefore };
    }

    return {
        temperature: optT,
        nllBefore: +nllBefore.toFixed(6),
        nllAfter: +nllAfter.toFixed(6),
        eceBefore: +eceBefore.toFixed(6),
        eceAfter: +eceAfter.toFixed(6),
    };
}

/**
 * 统计决策样本在指定参数下的漏译、同语多送、范围外送译与按来源拆分指标。
 */
export function evaluateDecisions(samples, params) {
    const overall = {
        cases: 0, translate: 0, target: 0, excluded: 0,
        missed: 0, redundant: 0, outside: 0, correct: 0,
    };
    const bySource = {};

    for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const verdict = decide({
            stats: s.stats,
            scored: s.scored,
            vocab: s.vocab,
            policy: s.policy,
            text: s.text,
            params,
            checkReferences: s.checkReferences ?? true,
        });
        const srcKey = s.source || 'all';
        const bucket = bySource[srcKey] ??= {
            cases: 0, translate: 0, target: 0, excluded: 0,
            missed: 0, redundant: 0, outside: 0, correct: 0,
        };

        const action = s.action || (s.expectedSend ? 'translate' : 'target');
        const ok = s.expectedSend ? verdict.send : !verdict.send;
        for (const stat of [overall, bucket]) {
            stat.cases++;
            stat[action]++;
            if (ok) {
                stat.correct++;
            } else if (action === 'translate') {
                stat.missed++;
            } else if (action === 'target') {
                stat.redundant++;
            } else {
                stat.outside++;
            }
        }
    }

    return { overall, bySource };
}

/**
 * 检查是否所有来源均满足漏译率上限（默认 < 0.45%，留出 0.05% 安全余量冲刺 blind < 0.5%）。
 */
function passesRecallGuard(metrics, maxMissedRate) {
    for (const bucket of Object.values(metrics.bySource)) {
        if (bucket.translate > 0 && bucket.missed / bucket.translate >= maxMissedRate) {
            return false;
        }
    }
    return metrics.overall.translate === 0 ||
        metrics.overall.missed / metrics.overall.translate < maxMissedRate;
}

/**
 * 为单个字系网格搜索最优 (shortGapTarget, shortGapSource, minProbSkip)。
 * 约束：各来源漏译率 < maxMissedRate；目标：最小化同语多送（其次最小化范围外送译与漏译）。
 */
export function fitScriptThresholds(samples, script, temperature, options = {}) {
    const maxMissedRate = options.maxMissedRate ?? 0.0045;
    const baseParams = options.baseParams ? mergeParams(options.baseParams) : DEFAULT_PARAMS;
    const baseCfg = baseParams[script];

    const targetGaps = options.targetGaps ?? (
        script === 'latin' ? [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0] :
            script === 'cyrillic' ? [0.4, 0.8, 1.2, 1.6, 2.0, 2.5, 3.0, 4.0] :
                [0.2, 0.5, 0.8, 1.2, 1.6, 2.0, 2.5, 3.0]
    );
    const sourceGaps = options.sourceGaps ?? (
        script === 'latin' ? [0.5, 1.0, 1.5, 2.0, 2.5, 3.0] :
            [0.3, 0.6, 1.0, 1.4, 2.0]
    );
    const probFloors = options.probFloors ?? [0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90];

    let best = null;
    let fallback = null;

    for (const shortGapTarget of targetGaps) {
        for (const minProbSkip of probFloors) {
            const candidateParams = mergeParams({
                ...baseParams,
                temperature: { ...baseParams.temperature, [script]: temperature },
                [script]: {
                    ...baseCfg,
                    shortGapTarget,
                    shortGapSource: Math.min(shortGapTarget, baseCfg.shortGapSource),
                    minProbSkip,
                },
            });
            const metrics = evaluateDecisions(samples, candidateParams);
            const ov = metrics.overall;

            if (!fallback || ov.missed < fallback.metrics.overall.missed ||
                (ov.missed === fallback.metrics.overall.missed && ov.redundant < fallback.metrics.overall.redundant)) {
                fallback = { shortGapTarget, shortGapSource: candidateParams[script].shortGapSource, minProbSkip, metrics };
            }

            if (!passesRecallGuard(metrics, maxMissedRate)) continue;
            if (!best ||
                ov.redundant < best.metrics.overall.redundant ||
                (ov.redundant === best.metrics.overall.redundant && ov.outside < best.metrics.overall.outside) ||
                (ov.redundant === best.metrics.overall.redundant && ov.outside === best.metrics.overall.outside && ov.missed < best.metrics.overall.missed)) {
                best = { shortGapTarget, shortGapSource: candidateParams[script].shortGapSource, minProbSkip, metrics };
            }
        }
    }

    const chosen = best ?? fallback;
    // 在最优 (shortGapTarget, minProbSkip) 上进一步精调 shortGapSource
    let bestSourceGap = chosen.shortGapSource;
    let bestMetrics = chosen.metrics;
    for (const shortGapSource of sourceGaps) {
        const candidateParams = mergeParams({
            ...baseParams,
            temperature: { ...baseParams.temperature, [script]: temperature },
            [script]: {
                ...baseCfg,
                shortGapTarget: chosen.shortGapTarget,
                shortGapSource,
                minProbSkip: chosen.minProbSkip,
            },
        });
        const metrics = evaluateDecisions(samples, candidateParams);
        if (!passesRecallGuard(metrics, maxMissedRate)) continue;
        if (metrics.overall.outside < bestMetrics.overall.outside ||
            (metrics.overall.outside === bestMetrics.overall.outside && metrics.overall.redundant < bestMetrics.overall.redundant)) {
            bestSourceGap = shortGapSource;
            bestMetrics = metrics;
        }
    }

    return {
        script,
        satisfiedRecall: Boolean(best),
        shortGapTarget: chosen.shortGapTarget,
        shortGapSource: bestSourceGap,
        minProbSkip: chosen.minProbSkip,
        metrics: bestMetrics,
    };
}

/**
 * 分字系独立校准完整参数。
 *
 * @param {object} input
 * @param {Record<string, Array<{logits: number[], labelIdx: number}>>} input.tempSamples  按字系分组的纯分类样本
 * @param {Record<string, Array<object>>} input.decisionSamples 按字系分组的决策样本
 * @param {object} [options]
 */
export function calibrateAll({ tempSamples = {}, decisionSamples = {} }, options = {}) {
    const scripts = ['latin', 'cyrillic', 'han'];
    const baseParams = options.baseParams ? mergeParams(options.baseParams) : DEFAULT_PARAMS;
    const temperature = { ...baseParams.temperature };
    const fitted = {
        version: 1,
        temperature,
        latin: { ...baseParams.latin },
        cyrillic: { ...baseParams.cyrillic },
        han: { ...baseParams.han },
        foreign: { ...baseParams.foreign },
    };
    const report = {};

    for (const script of scripts) {
        const ts = tempSamples[script] || [];
        const tempResult = fitTemperature(ts, options);
        temperature[script] = tempResult.temperature;

        const ds = decisionSamples[script] || [];
        let thresholdResult = null;
        if (ds.length > 0) {
            thresholdResult = fitScriptThresholds(ds, script, tempResult.temperature, {
                ...options,
                baseParams: fitted,
            });
            fitted[script] = {
                ...fitted[script],
                shortGapTarget: thresholdResult.shortGapTarget,
                shortGapSource: thresholdResult.shortGapSource,
                minProbSkip: thresholdResult.minProbSkip,
            };
        }

        report[script] = {
            temperature: tempResult,
            thresholds: thresholdResult ? {
                satisfiedRecall: thresholdResult.satisfiedRecall,
                shortGapTarget: thresholdResult.shortGapTarget,
                shortGapSource: thresholdResult.shortGapSource,
                minProbSkip: thresholdResult.minProbSkip,
                overall: thresholdResult.metrics.overall,
                bySource: thresholdResult.metrics.bySource,
            } : null,
        };
    }

    return { params: fitted, report };
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--scores' && argv[i + 1]) out.scores = argv[++i];
        else if (argv[i] === '--out' && argv[i + 1]) out.out = argv[++i];
        else if (argv[i] === '--max-missed' && argv[i + 1]) out.maxMissedRate = Number(argv[++i]);
    }
    return out;
}

if (import.meta.main) {
    const args = parseArgs(process.argv.slice(2));
    if (!args.scores) {
        console.log('用法: node scripts/language-v8/decision/calibrate.mjs --scores <open-scores.jsonl> [--out calibrated.json] [--max-missed 0.0045]');
        process.exit(0);
    }
    assertOpenPath(args.scores);
    assertOpenPath(args.out);
    const lines = readFileSync(resolve(args.scores), 'utf8').trim().split('\n').filter(Boolean);
    const tempSamples = { latin: [], cyrillic: [], han: [] };
    const decisionSamples = { latin: [], cyrillic: [], han: [] };
    for (const line of lines) {
        const row = JSON.parse(line);
        const s = row.script || row.scored?.script;
        if (!tempSamples[s]) continue;
        if (Number.isInteger(row.labelIdx) && row.scored?.logits) {
            tempSamples[s].push({ logits: row.scored.logits, labelIdx: row.labelIdx });
        }
        if (row.policy && typeof row.expectedSend === 'boolean') {
            decisionSamples[s].push(row);
        }
    }
    const result = calibrateAll({ tempSamples, decisionSamples }, { maxMissedRate: args.maxMissedRate ?? 0.0045 });
    const outJson = JSON.stringify(result.params, null, 2) + '\n';
    if (args.out) {
        writeFileSync(resolve(args.out), outJson, 'utf8');
        console.log('已写入校准参数:', args.out);
    } else {
        console.log(outJson);
    }
    console.error(JSON.stringify(result.report, null, 2));
}
