// 离线评估器。只把可观测输入传给候选，基线直接加载扩展源码。
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { generate, readBank, regression, LANGUAGES, SEED } from './generator.mjs';

export async function production(file) {
    const root = resolve(import.meta.dirname, '../..');
    const [bundle] = await build({
        root, configFile: false, logLevel: 'error', resolve: { alias: { '@': root } },
        build: {
            target: 'esnext', write: false, minify: false,
            lib: { entry: resolve(root, 'entrypoints', file), formats: ['es'] },
        },
    });
    return import('data:text/javascript;base64,' + Buffer.from(bundle.output[0].code).toString('base64'));
}

export function baseline(api) {
    return {
        predict({ text, page, to, sources }) {
            const skip = api.shouldSkipTranslation(text, to, sources, () => page);
            return { ranges: skip ? [] : [[0, text.length]], nn: 0 };
        },
        identify({ text, page }) {
            return api.detectTextLanguage(text, page)?.language;
        },
    };
}

export function development(seed = SEED) {
    const rows = readBank('dev');
    return [...generate(rows, 'mono', rows.length, seed), ...generate(rows, 'mixed', rows.length, seed),
        ...generate(rows, 'stress', rows.length, seed + 1), ...regression()];
}

function checkRanges(text, ranges) {
    if (!Array.isArray(ranges)) throw new TypeError('候选必须返回区间数组');
    let last = 0;
    for (const span of ranges) {
        if (!Array.isArray(span) || span.length !== 2) throw new TypeError('区间必须为 [start, end]');
        const [start, end] = span;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < last || end <= start ||
            end > text.length || !text.slice(start, end).isWellFormed()) throw new RangeError('无效送译区间');
        last = end;
    }
}

// 统计每个真值片段是否完整送译。只看字母，句末空格或标点不影响计分。
export function grade({ input: { text }, expected }, { ranges, nn }) {
    checkRanges(text, ranges);
    if (!Number.isSafeInteger(nn) || nn < 0) throw new TypeError('缺少实际 NN 调用数');
    const scores = { cases: 1, correct: 1, nnCalls: nn, routed: Number(nn > 0),
        translate: 0, target: 0, excluded: 0, missed: 0, redundant: 0, outside: 0 };
    let i = 0;
    for (const { start, end, action } of expected) {
        let any = false, all = true;
        for (let j = start; j < end;) {
            const char = String.fromCodePoint(text.codePointAt(j));
            if (/\p{L}/u.test(char)) {
                while (i < ranges.length && ranges[i][1] <= j) i++;
                const covered = i < ranges.length && ranges[i][0] <= j;
                any ||= covered;
                all &&= covered;
            }
            j += char.length;
        }
        scores[action]++;
        if (action === 'translate' ? !all : any) {
            scores.correct = 0;
            scores[action === 'translate' ? 'missed' : action === 'target' ? 'redundant' : 'outside']++;
        }
    }
    return scores;
}

function add(total, values) {
    for (const [key, value] of Object.entries(values)) total[key] = (total[key] ?? 0) + value;
}

function freezeInput(input) {
    input.hints.forEach(Object.freeze);
    Object.freeze(input.hints);
    Object.freeze(input.sources);
    return Object.freeze(input);
}

function label(language) {
    if (!language || language === 'und') return 'unknown';
    return LANGUAGES.includes(language) ? language : 'other';
}

// 使用同序样本配对。计时不含数据准备、评分和用于单语诊断的第二次识别。
export function evaluate(rows, model, reference) {
    const total = {}, suites = {}, languages = {}, elapsed = [], outcomes = new Uint8Array(rows.length);
    if (!rows.length || (reference && reference.length !== rows.length)) throw new Error('样本数量不符');
    for (const row of rows) freezeInput(row.input);
    for (const row of rows.slice(0, 200)) model.predict(row.input);
    for (const [i, row] of rows.entries()) {
        const start = performance.now();
        const prediction = model.predict(row.input);
        elapsed.push((performance.now() - start) * 1000);
        const scores = grade(row, prediction);
        outcomes[i] = scores.correct;
        if (reference) {
            scores.fixed = Number(!reference[i] && scores.correct);
            scores.regressed = Number(reference[i] && !scores.correct);
        }
        add(total, scores);
        add(suites[row.kind] ??= {}, scores);
        if (row.kind === 'mono' || row.kind === 'ui' || row.kind === 'page') {
            add(languages[row.expected[0].lang] ??= {}, scores);
        }
    }
    if (model.identify) {
        for (const row of rows) {
            if (!['mono', 'ui', 'page'].includes(row.kind)) continue;
            const { text, page, local, hints } = row.input;
            const guess = label(model.identify({ text, page, local, hints }));
            const lang = row.expected[0].lang;
            const lid = { identified: Number(guess === label(lang)), unknown: Number(guess === 'unknown') };
            add(languages[lang], lid);
            add(suites[row.kind], lid);
        }
    }
    elapsed.sort((a, b) => a - b);
    const us = p => +elapsed[Math.ceil(p * elapsed.length) - 1].toFixed(3);
    const latencyUs = { p50: us(0.50), p95: us(0.95), p99: us(0.99) };
    return { report: { total, suites, languages, latencyUs }, outcomes };
}

export async function compare(rows, api, candidates = []) {
    const b0 = evaluate(rows, baseline(api));
    const reports = { baseline: b0.report };
    for (const { name, create } of candidates) {
        if (Object.hasOwn(reports, name)) throw new Error('重名候选 ' + name);
        const start = performance.now();
        const model = await create(api);
        const initMs = +(performance.now() - start).toFixed(3);
        reports[name] = { ...evaluate(rows, model, b0.outcomes).report, initMs };
    }
    return reports;
}

if (import.meta.main) {
    const [, , file, ...variants] = process.argv;
    const candidates = [];
    if (file) {
        const { create } = await import(pathToFileURL(resolve(file)));
        for (const name of variants.length ? variants : ['candidate']) {
            candidates.push({ name, create: api => create(api, name) });
        }
    }
    const seed = Number(process.env.LANGUAGE_SEED ?? SEED);
    const reports = await compare(development(seed), await production('utils/common.ts'), candidates);
    console.log(JSON.stringify({ seed, reports }, null, 2));
}
