// 将冻结候选打包到离线空白页。唯一替换的是 Node 文件读取，权重在初始化前已进入内存。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { ROOT } from './generator.mjs';
import { development } from './evaluate.mjs';
import { create } from './decision.mjs';
import selection from './selection.json' with { type: 'json' };

const assets = {};
for (const file of ['wide-linear.bin', 'tiny.bin']) {
    const bytes = readFileSync(resolve(ROOT, file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), selection.weights[file].sha256);
    assets[file] = bytes.toString('base64');
}
const [bundle] = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
        name: 'offline-weights', enforce: 'pre',
        resolveId(id) { if (id === 'node:fs') return '\0weights'; },
        load(id) {
            if (id === '\0weights') return 'export const readFileSync = path => globalThis.weights[path.split("/").pop()];';
        },
    }],
    build: {
        target: 'esnext', write: false, minify: 'esbuild',
        lib: { name: 'LanguageExperiment', entry: resolve(import.meta.dirname, 'decision.mjs'), formats: ['iife'] },
    },
});
const script = bundle.output[0].code;
const rows = development();
const model = create(undefined, selection.best);
const browser = await chromium.launch({channel: 'chrome', headless: true});
try {
    const page = await browser.newPage();
    await page.context().setOffline(true);
    await page.addScriptTag({content: script});
    const initMs = await page.evaluate(({ assets, name }) => {
        globalThis.weights = Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, Uint8Array.fromBase64(v)]));
        const start = performance.now();
        globalThis.model = LanguageExperiment.create(undefined, name);
        return performance.now() - start;
    }, {assets, name: selection.best});
    const durations = [];
    for (let i = 0; i < rows.length; i += 1000) {
        const inputs = rows.slice(i, i + 1000).map(row => row.input);
        const result = await page.evaluate(({inputs, warm}) => {
            if (warm) for (const input of inputs.slice(0, 200)) globalThis.model.predict(input);
            const predictions = [], elapsed = [];
            for (const input of inputs) {
                const start = performance.now();
                const prediction = globalThis.model.predict(input);
                elapsed.push((performance.now() - start) * 1000);
                predictions.push(prediction);
            }
            return {predictions, elapsed};
        }, {inputs, warm: !i});
        for (const [j, input] of inputs.entries()) {
            assert.deepEqual(result.predictions[j], model.predict(input), '浏览器输出不同 ' + rows[i + j].id);
        }
        durations.push(...result.elapsed);
    }
    durations.sort((a, b) => a - b);
    const p99Us = Math.round(durations[Math.ceil(durations.length * 0.99) - 1]);
    const codeBytes = Buffer.byteLength(script);
    console.log({ chrome: browser.version(), model: selection.best, matched: durations.length,
        initMs: +initMs.toFixed(3), p99Us, codeBytes, totalBytes: codeBytes + selection.scores[selection.best].bytes });
} finally {
    await browser.close();
}
