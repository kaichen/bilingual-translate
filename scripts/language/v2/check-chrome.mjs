// 离线 Chrome 仅重放开发输入。把 Node 文件读取换成已校验的内存权重。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { ROOT, hash, suites } from './banks.mjs';
import { create } from './pipeline.mjs';

const wave = process.argv[2];
assert.ok(['a', 'b', 'c'].includes(wave));
const selection = JSON.parse(readFileSync(resolve(import.meta.dirname, 'freeze-' + wave + '.json')));
const name = selection.winner, model = create(undefined, name);
const weights = {};
let size = 0;
for (const file of ['domain', 'vocabulary', ...(['hybrid', 'nn'].includes(name) ? ['tiny'] : [])]) {
    const bytes = readFileSync(resolve(ROOT, file === 'tiny' ? '../language-v1' : '.', file + '.bin'));
    assert.equal(hash(bytes), selection.weights[file].sha256);
    weights[file + '.bin'] = bytes.toString('base64');
    size += bytes.length;
}
assert.equal(size, selection.sizes[name]);

async function script(name, entry) {
    const [bundle] = await build({
        configFile:false, logLevel:'error',
        plugins:[{
            name:'offline-weights', enforce:'pre',
            resolveId(id) { if (id === 'node:fs') return '\0weights'; },
            load(id) {
                if (id === '\0weights') return 'export const readFileSync = path => globalThis.weights[path.split("/").pop()];';
            },
        }],
        build:{target:'esnext', write:false, minify:'esbuild', lib:{name, entry, formats:['iife']}},
    });
    return bundle.output[0].code;
}

const code = await script('Detector', resolve(import.meta.dirname, 'pipeline.mjs'));
const adapter = await script('Adapter', resolve(import.meta.dirname, 'dom.mjs'));
const capture = await script('Segments', resolve('entrypoints/main/segments.ts'));
const banks = await suites();
const browser = await chromium.launch({channel:'chrome', headless:true});
try {
    const page = await browser.newPage();
    await page.context().setOffline(true);
    for (const content of [code, adapter, capture]) await page.addScriptTag({content});
    const initMs = await page.evaluate(({weights, name}) => {
        globalThis.weights = Object.fromEntries(Object.entries(weights).map(([k,v]) => [k, Uint8Array.fromBase64(v)]));
        const start = performance.now();
        globalThis.model = Detector.create(undefined, name);
        return performance.now() - start;
    }, {weights, name});
    const roundTrip = await page.evaluate(async () => {
        document.body.innerHTML = '<p>需要保留这个中文标题和标点。<br><code>PRIVATE</code>' +
            '<i style="display:none">HIDDEN</i><bdi>🧭 Please read <a>the complete guide</a> carefully.</bdi></p>';
        const host = document.querySelector('p'), before = host.innerHTML, link = host.querySelector('a');
        const target = {kind:'element', element:host, host, anchor:host, nodes:[host]};
        const sent = [];
        const undo = await Adapter.replay(Segments, target, globalThis.model, {to:'zh-Hans'}, text => {
            sent.push(text);
            return text.replace('the complete guide', '完整指南');
        });
        const ok = sent.length === 1 && sent[0].includes('Please read') && !/PRIVATE|HIDDEN|保留/.test(sent[0]) &&
            link === host.querySelector('a') && link.textContent === '完整指南';
        undo?.();
        const late = await Adapter.replay(Segments, target, globalThis.model, {to:'zh-Hans'}, text => {
            link.textContent = 'a newer version';
            return text;
        });
        return ok && late === null && link.textContent === 'a newer version' &&
            host.innerHTML.replace('a newer version', 'the complete guide') === before;
    });
    assert.ok(roundTrip, '页面回放失败');
    const results = {};
    for (const [key, rows] of Object.entries(banks)) {
        const us = [];
        for (let i = 0; i < rows.length; i += 500) {
            const inputs = rows.slice(i, i + 500).map(r => r.input);
            const data = await page.evaluate(({inputs, warm}) => {
                if (warm) for (const x of inputs.slice(0, 200)) globalThis.model.predict(x);
                return inputs.map(x => {
                    const t = performance.now();
                    const prediction = globalThis.model.predict(x);
                    return [prediction, (performance.now() - t) * 1000];
                });
            }, {inputs, warm: !i});
            for (const [j, [prediction, elapsed]] of data.entries()) {
                assert.deepEqual(prediction, model.predict(inputs[j]), '区间或前向次数不符 ' + rows[i + j].id);
                us.push(elapsed);
            }
        }
        us.sort((a, b) => a - b);
        results[key] = {matched: us.length, p99Us: Math.round(us[Math.ceil(.99 * us.length) - 1])};
    }
    console.log(JSON.stringify({chrome:browser.version(), name, initMs, roundTrip, weights:size,
        modelBytes:Buffer.byteLength(code), adapterBytes:Buffer.byteLength(adapter), results}));
} finally {
    await browser.close();
}
