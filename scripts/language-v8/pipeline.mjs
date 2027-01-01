// scripts/language-v8 端到端推理管线：
// 组装 fast-engine (scanner / scorer / bitset-vocab / boundaries) + moe-train 权重 (v8.bin) + decision-rules (rules.mjs / calibrated.json)，
// 暴露标准 { predict(input), identify(input) } 接口，完全兼容 scripts/language/evaluate.mjs 的 grade/evaluate。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createScanResult, scanText } from './engine/scanner.mjs';
import { loadModel, createScoreResult, scoreScan } from './engine/scorer.mjs';
import { createVocabResult, queryBitset } from './engine/bitset-vocab.mjs';
import { createBoundaryResult, findBoundaries } from './engine/boundaries.mjs';
import { DEFAULT_PARAMS, decideSegment, mergeParams } from './decision/rules.mjs';
import { DEFAULT_CALIBRATED_PATH, DEFAULT_WEIGHT_PATH } from './contract.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

function resolveMainRepoRoot() {
    try {
        const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        return dirname(resolve(REPO_ROOT, common));
    } catch {
        return REPO_ROOT;
    }
}

/** 解析权重文件路径（支持自定义路径、当前仓库及 git worktree 回退主仓库 .agents/out）。 */
export function resolveWeightPath(weightPath = DEFAULT_WEIGHT_PATH) {
    const direct = resolve(REPO_ROOT, weightPath);
    if (existsSync(direct)) return direct;
    const fromCwd = resolve(weightPath);
    if (existsSync(fromCwd)) return fromCwd;
    const mainRoot = resolveMainRepoRoot();
    const fromMain = resolve(mainRoot, weightPath);
    if (existsSync(fromMain)) return fromMain;
    throw new Error(`找不到 v8 权重文件: ${weightPath}（已检查 ${direct} 与 ${fromMain}）`);
}

/** 加载校准参数（优先显式对象/路径，其次 decision/calibrated.json，缺省用 DEFAULT_PARAMS）。 */
export function loadParams(paramsOrPath) {
    if (!paramsOrPath) {
        const defaultFile = resolve(REPO_ROOT, DEFAULT_CALIBRATED_PATH);
        if (existsSync(defaultFile)) {
            return mergeParams(JSON.parse(readFileSync(defaultFile, 'utf8')));
        }
        return DEFAULT_PARAMS;
    }
    if (typeof paramsOrPath === 'string') {
        const p = resolve(REPO_ROOT, paramsOrPath);
        return mergeParams(JSON.parse(readFileSync(p, 'utf8')));
    }
    return mergeParams(paramsOrPath);
}

/**
 * 创建 v8 端到端检测与送译决策管线实例。
 * 稳态零不必要堆分配：复用 boundary/scan/score/vocab/policy 容器与懒求值回调。
 *
 * @param {object} [options]
 * @param {string|Uint8Array|Buffer} [options.weights] 权重路径或字节缓冲
 * @param {object} [options.model] 已解析的 loadModel() 对象（优先于 weights）
 * @param {string|object} [options.params] 校准参数路径或覆盖对象
 * @param {boolean} [options.checkReferences=true] 长段参考文献拦截开关
 * @param {object} [options.boundaryOpts] 透传给 findBoundaries 的可选参数
 */
export function createPipeline(options = {}) {
    let model = options.model;
    let weightBytes = 0;
    let weightFile = null;
    if (!model) {
        if (options.weights instanceof Uint8Array) {
            weightBytes = options.weights.byteLength;
            model = loadModel(options.weights);
        } else {
            weightFile = resolveWeightPath(options.weights ?? DEFAULT_WEIGHT_PATH);
            const raw = readFileSync(weightFile);
            weightBytes = raw.byteLength;
            model = loadModel(raw);
        }
    } else {
        weightBytes = model.totalBytes ?? 0;
    }

    const params = loadParams(options.params);
    const checkReferences = options.checkReferences ?? true;
    const boundaryOpts = options.boundaryOpts;
    const maxChars = model.maxChars ?? 160;

    // 预分配复用状态（单线程同步执行，零闭包/容器分配）
    const boundaryOut = createBoundaryResult();
    const vocabOut = createVocabResult();
    const idScan = createScanResult();
    const idScore = createScoreResult();
    const idSeg = { scan: idScan, score: idScore, hasScore: false };
    const policyBuf = { to: '', sources: undefined, page: undefined, local: undefined };

    let activeSeg = null;
    const lazyScore = expert => {
        if (activeSeg.hasScore && activeSeg.score.script === expert) {
            return activeSeg.score;
        }
        scoreScan(activeSeg.scan, model, expert, activeSeg.score);
        activeSeg.hasScore = true;
        return activeSeg.score;
    };
    const lazyVocab = lang => queryBitset(activeSeg.scan, lang, model, vocabOut);

    return {
        model,
        params,
        weightBytes,
        weightFile,

        predict(input) {
            const text = input.text;
            const len = text.length;
            if (!len) return { ranges: [], nn: 0 };

            const bounds = findBoundaries(input, model, boundaryOut, boundaryOpts);
            const count = bounds.count;
            const segs = bounds.segments;
            const ranges = [];

            policyBuf.to = input.to;
            policyBuf.sources = input.sources;
            policyBuf.page = input.page;

            for (let i = 0; i < count; i++) {
                const seg = segs[i];
                const start = seg.start;
                const end = seg.end;
                if (end <= start) continue;

                if (!seg.hasScan) {
                    scanText(text, start, end, seg.scan, maxChars);
                    seg.hasScan = true;
                    seg.hasScore = false;
                }
                if (seg.scan.letters === 0) continue;

                policyBuf.local = seg.langHint ?? input.local;
                activeSeg = seg;
                const rawSlice = (start === 0 && end === len) ? text : text.slice(start, end);
                const verdict = decideSegment(
                    seg.scan,
                    lazyScore,
                    lazyVocab,
                    policyBuf,
                    params,
                    rawSlice,
                    checkReferences,
                );
                if (verdict.send) {
                    ranges.push([start, end]);
                }
            }
            activeSeg = null;
            return { ranges, nn: 0 };
        },

        identify(input) {
            const text = input.text;
            if (!text || !text.length) return undefined;
            scanText(text, 0, text.length, idScan, maxChars);
            if (idScan.letters === 0) return undefined;
            idSeg.hasScore = false;
            activeSeg = idSeg;
            const verdict = decideSegment(
                idScan,
                lazyScore,
                lazyVocab,
                null,
                params,
                text,
                checkReferences,
            );
            activeSeg = null;
            return verdict.lang;
        },
    };
}

/** 兼容 scripts/language/evaluate.mjs CLI 的工厂约定 create(api, name) */
export function create(_api, _name = 'v8', options = {}) {
    return createPipeline(options);
}
