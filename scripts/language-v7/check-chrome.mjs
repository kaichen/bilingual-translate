// 先按原方法重放无邻段数据，再独立重放实际上下文。浏览器只收到推断字段。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { hash } from '../language/v2/banks.mjs';
import { checkChrome } from '../language-v4/check-chrome.mjs';
import { development } from './banks.mjs';
import { checkArticle, bundle } from './check-article.mjs';
import { manifest } from './experiment.mjs';
import * as pipeline from './pipeline.mjs';

export async function checkContext(name, current, api, entry) {
    const {options} = current.registry[name];
    const data = api.resources(options);
    const weights = {};
    for (const [key, buffer] of Object.entries(data)) {
        assert.equal(hash(buffer), current.weights[key].sha256);
        weights[key] = buffer.toString('base64');
    }
    const model = api.create(data, options);
    const code = await bundle('Detector', entry);
    const sets = development();
    const results = {};
    const browser = await chromium.launch({channel: 'chrome', headless: true});
    try {
        const page = await browser.newPage();
        await page.context().setOffline(true);
        await page.addScriptTag({content: code});
        await page.evaluate(({weights, options}) => {
            const data = Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Uint8Array.fromBase64(v)]));
            globalThis.model = Detector.create(data, options);
        }, {weights, options});
        const article = await checkArticle(page);
        for (const [key, rows] of Object.entries(sets)) {
            const us = [];
            for (let i = 0; i < rows.length; i += 300) {
                const inputs = rows.slice(i, i + 300).map(row => row.input);
                const data = await page.evaluate(({inputs, warm}) => {
                    if (warm) for (const x of inputs.slice(0, 200)) globalThis.model.predict(x);
                    return inputs.map(input => {
                        const start = performance.now();
                        const result = globalThis.model.predict(input);
                        return [result, (performance.now() - start) * 1000];
                    });
                }, {inputs, warm: !i});
                for (const [index, [result, elapsed]] of data.entries()) {
                    assert.deepEqual(result, model.predict(inputs[index]), '邻段决策不符 ' + key + '/' + (i + index));
                    us.push(elapsed);
                }
            }
            us.sort((a, b) => a - b);
            const p99Us = Math.round(us[Math.ceil(us.length * .99) - 1]);
            assert.ok(p99Us < 1000, '文章推断耗时超限 ' + key);
            results[key] = {matched: us.length, p99Us};
        }
        console.log(JSON.stringify({name, chrome: browser.version(), article, results}));
    } finally {
        await browser.close();
    }
}

if (import.meta.main) {
    const current = manifest();
    const wave = process.argv[2];
    assert.ok(['j', 'k'].includes(wave));
    const saved = JSON.parse(readFileSync(resolve(import.meta.dirname, 'freeze-' + wave + '.json')));
    assert.equal(saved.wave, wave);
    for (const [k, v] of Object.entries(current)) assert.deepEqual(saved[k], v);
    const entry = resolve(import.meta.dirname, 'pipeline.mjs');
    await checkChrome(saved.winner, current, pipeline, entry);
    await checkContext(saved.winner, current, pipeline, entry);
}
