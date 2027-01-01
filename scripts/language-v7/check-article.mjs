import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';

export async function bundle(name, entry) {
    const [built] = await build({
        configFile: false, logLevel: 'error',
        plugins: [{
            name: 'local-only', enforce: 'pre',
            resolveId(id) { if (id === 'node:fs') return '\0local'; },
            load(id) {
                if (id === '\0local') return 'export function readFileSync(){throw new Error("禁止外部读取")}';
            },
        }],
        build: {target: 'esnext', write: false, minify: 'esbuild', lib: {name, entry: resolve(entry), formats: ['iife']}},
    });
    return built.output[0].code;
}

export async function checkArticle(page) {
    await page.addScriptTag({content: await bundle('Context', 'scripts/language-v7/article-dom.mjs')});
    await page.addScriptTag({content: await bundle('Segments', 'entrypoints/main/segments.ts')});
    const result = await page.evaluate(async () => {
        const lead = 'The main library was designed for long term storage of maps and drawings from the former port.';
        const near = 'The city council approved the plans and opened the new library three years ago.';
        const privateText = 'Private material should never reach the context or any translation request for this paragraph.';
        document.body.innerHTML = '<article><p>' + privateText + '</p></article>' +
            '<article><p aria-hidden="true">' + privateText + '</p><p style="display:none">' + privateText +
            '</p><p data-bt-translated="true">' + privateText + '</p><p><code>PRIVATE</code><em>' + lead +
            '</em></p><p>' + near + '</p><p id="focus">A. Jones, <a>The old port</a>. 1970, pp. 25–27.</p>' +
            '<aside><p>' + privateText + '</p></aside></article>';
        const host = document.querySelector('#focus');
        const target = {kind: 'element', host, element: host, nodes: [host], anchor: host};
        const before = document.body.innerHTML, link = host.querySelector('a');
        let calls = 0;
        const model = {predict({text, neighbors}) {
            if (JSON.stringify(neighbors) !== JSON.stringify([lead, near])) throw new Error('文章取段有误');
            return {ranges: [[0, text.length]]};
        }};
        const undo = await Context.replayArticle(Segments, target, model, {}, text => {
            calls++;
            if (text.includes(lead) || text.includes(near) || /private/iu.test(text)) throw new Error('越过请求边界');
            return text.replace('The old port', '旧港');
        });
        const translated = link === host.querySelector('a') && link.textContent === '旧港';
        undo();
        const restored = document.body.innerHTML === before;
        const times = [];
        for (let i = 0; i < 1100; i++) {
            const start = performance.now();
            Context.collect(Segments, target);
            if (i >= 100) times.push((performance.now() - start) * 1000);
        }
        const late = await Context.replayArticle(Segments, target, model, {}, text => {
            host.previousElementSibling.hidden = true;
            return text.replace('The old port', '过期');
        });
        const stale = late === null && host.querySelector('a') === link && link.textContent === 'The old port';
        return {calls, translated, restored, stale, captureP99Us: Math.round(times.sort((a, b) => a - b)[989])};
    });
    assert.ok(result.calls === 1 && result.translated && result.restored && result.stale);
    return result;
}

if (import.meta.main) {
    const browser = await chromium.launch({channel: 'chrome', headless: true});
    try {
        const page = await browser.newPage();
        await page.context().setOffline(true);
        console.log(JSON.stringify({chrome: browser.version(), ...await checkArticle(page)}));
    } finally {
        await browser.close();
    }
}
