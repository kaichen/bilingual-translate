// 离线 Chrome 仅重放开发输入。把 Node 文件读取换成已校验的内存权重。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { hash, primary } from '../language/v2/banks.mjs';
import { open } from './banks.mjs';
import { create, resources } from './pipeline.mjs';
import { manifest } from './experiment.mjs';
import { size } from '../language-v3/compare.mjs';

if (import.meta.main) {
    const arg = process.argv[2];
    const current = manifest();
    let name = arg;
    if (arg === 'd' || arg === 'e') {
        const frozen = JSON.parse(readFileSync(resolve(import.meta.dirname, 'freeze-' + arg + '.json')));
        assert.equal(frozen.wave, arg);
        for (const [key, value] of Object.entries(current)) assert.deepEqual(frozen[key], value);
        name = frozen.winner;
    }
    assert.ok(Object.hasOwn(current.registry, name), '请提供批次或候选名称');
    await checkChrome(name, current, {resources, create}, resolve(import.meta.dirname, 'pipeline.mjs'));
}

async function script(name, entry) {
    const [bundle] = await build({
        configFile:false, logLevel:'error',
        plugins:[{
            name:'offline-weights', enforce:'pre',
            resolveId(id) { if (id === 'node:fs') return '\0weights'; },
            load(id) {
                if (id === '\0weights') return 'export function readFileSync() { throw new Error("不得读取外部资源"); }';
            },
        }],
        build:{target:'esnext', write:false, minify:'esbuild', lib:{name, entry, formats:['iife']}},
    });
    return bundle.output[0].code;
}

// 所有后续批次在同一批开放输入上比较 Node 与 Chrome。推断包从对应冻结代码单独构建。
export async function checkChrome(name, current, pipeline, entry) {
    const {options, bytes} = current.registry[name];
    const data = pipeline.resources(options), weights = {};
    assert.equal(size(data), bytes);
    for (const [key, buffer] of Object.entries(data)) {
        assert.equal(hash(buffer), current.weights[key].sha256);
        weights[key] = buffer.toString('base64');
    }
    const model = pipeline.create(data, options);

    const code = await script('Detector', entry);
    const adapter = await script('Adapter', resolve(import.meta.dirname, '../language/v2/dom.mjs'));
    const capture = await script('Segments', resolve('entrypoints/main/segments.ts'));
    const banks = await open();
    const browser = await chromium.launch({channel:'chrome', headless:true});
    try {
        const page = await browser.newPage();
        await page.context().setOffline(true);
        for (const content of [code, adapter, capture]) await page.addScriptTag({content});
        const initMs = await page.evaluate(({weights, options}) => {
            const buffers = Object.fromEntries(Object.entries(weights).map(([k,v]) => [k, Uint8Array.fromBase64(v)]));
            const start = performance.now();
            globalThis.model = Detector.create(buffers, options);
            return performance.now() - start;
        }, {weights, options});
        const roundTrip = await page.evaluate(async () => {
            document.body.innerHTML = '<p>《お知らせ》是这篇文章中提到的书名。<br><code>PRIVATE</code>' +
                '<i style="display:none">HIDDEN</i><bdi>🧭 Please read <a>the complete guide</a> carefully.</bdi></p>';
            const host = document.querySelector('p'), before = host.innerHTML, link = host.querySelector('a');
            const target = {kind:'element', element:host, host, anchor:host, nodes:[host]};
            const sent = [];
            const undo = await Adapter.replay(Segments, target, globalThis.model, {to:'zh-Hans'}, text => {
                sent.push(text);
                return text.replace('the complete guide', '完整指南');
            });
            const ok = sent.length === 1 && sent[0].includes('Please read') && !/PRIVATE|HIDDEN|文章/.test(sent[0]) &&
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
        for (const key of primary) assert.ok(results[key].p99Us < 1000, 'Chrome 延迟超限 ' + key);
        console.log(JSON.stringify({chrome:browser.version(), name, initMs, roundTrip, weights:bytes,
            modelBytes:Buffer.byteLength(code), adapterBytes:Buffer.byteLength(adapter), results}));
    } finally {
        await browser.close();
    }
}
