// 使用临时 Chrome 配置，页面和网络响应全部使用本地样本，运行前先构建 MV3。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const context = await chromium.launchPersistentContext('', {
    channel: 'chrome', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--disable-background-networking', '--no-first-run'],
});
context.setDefaultTimeout(8000);
const errors = [];
context.on('page', page => page.on('pageerror', error => errors.push(error.message)));

async function until(condition, description, timeoutMs = 8000) {
    const end = Date.now() + timeoutMs;
    while (!await condition()) {
        if (Date.now() >= end) throw new Error('等待超时，' + description);
        await delay(20);
    }
}

try {
    const protocol = await context.browser().newBrowserCDPSession();
    const { id } = await protocol.send('Extensions.loadUnpacked', { path: path.resolve('.output/chrome-mv3') });
    const base = 'chrome-extension://' + id + '/';
    const settings = await context.newPage();
    await settings.goto(base + 'options.html');
    await settings.locator('h1').first().waitFor();
    const worker = context.serviceWorkers().find(item => item.url().startsWith(base))
        || await context.waitForEvent('serviceworker', item => item.url().startsWith(base));

    // 只替换最末端 fetch，保留消息校验、并发、缓存、合批和响应解析。
    await worker.evaluate(() => {
        self.calls = [];
        self.fetch = async (input, options = {}) => {
            const url = new URL(input);
            if (url.host === 'translate.googleapis.com') {
                const text = url.searchParams.get('q');
                self.calls.push({ text });
                if (self.hold) await new Promise(resolve => { self.release = resolve; });
                return Response.json([[['译文 ' + text]]]);
            }
            if (url.hostname !== 'service.test') throw new Error('意外的外部请求');
            const body = JSON.parse(options.body);
            const text = body.messages[1].content;
            const auth = new Headers(options.headers).get('authorization');
            self.calls.push({ path: url.pathname, text, auth, model: body.model });
            const content = text.includes('⟦1⟧') ? '阅读⟦1⟧指南⟦/1⟧。⟦2⟧' : '译文 ' + url.pathname;
            return Response.json({ choices: [{ message: { content } }] });
        };
    });
    const calls = () => worker.evaluate(() => self.calls);
    async function save(patch) {
        const result = await settings.evaluate(patch => chrome.runtime.sendMessage({ type: 'savePreferences', patch }), patch);
        assert.equal(result.success, true, result.error);
        return result.config;
    }
    async function openTab(url) {
        const created = context.waitForEvent('page');
        const tabId = await settings.evaluate(async () => (await chrome.tabs.create({ url: 'about:blank' })).id);
        const page = await created;
        await page.goto(url);
        const send = message => settings.evaluate(([tabId, message]) => chrome.tabs.sendMessage(tabId, message), [tabId, message]);
        const state = () => send({ type: 'getPageState' });
        await until(() => state().then(Boolean, () => false), '内容脚本加载');
        const command = async action => {
            const reply = await send({ type: 'contextMenuTranslate', action });
            assert.equal(reply?.status, 'success', JSON.stringify(reply));
        };
        return { page, command, state };
    }

    const config = await save({
        service: 'custom', custom: 'https://service.test/a', model: { custom: 'model-A' },
        token: { custom: 'token-A' }, sourceLanguages: [], useCache: true, display: 0,
    });
    // 两个文档在同一合批窗口提交时，任何一次请求都只能包含自己的正文。
    const another = await context.newPage();
    await another.goto(base + 'options.html');
    const submit = (page, origin) => page.evaluate(({ origin, routeId }) => chrome.runtime.sendMessage({
        type: 'translate', service: 'custom', purpose: 'page', requestId: crypto.randomUUID(), origin, routeId,
    }), { origin, routeId: config.routeId });
    const both = await Promise.all([submit(settings, 'Document one'), submit(another, 'Document two')]);
    assert.ok(both.every(r => r.success));
    assert.equal((await calls()).length, 2);
    for (const request of await calls()) {
        assert.notEqual(request.text.includes('Document one'), request.text.includes('Document two'));
        assert.equal(request.auth, 'Bearer token-A');
    }
    await another.close();

    await context.route('https://article.test/**', route => route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<article><p>Read $& <a href="#private" data-title="private">the guide</a>.<i hidden>private</i></p></article>',
    }));
    const article = await openTab('https://article.test/reading');
    const p = article.page;
    await p.evaluate(() => {
        window.link = document.querySelector('a');
        link.onclick = e => { e.preventDefault(); window.clicked = true; };
    });
    await article.command('fullPage');
    await p.waitForSelector('p[data-bt-single]');
    const sent = (await calls()).at(-1);
    assert.doesNotMatch(sent.text, /private|<a |href/);
    assert.match(sent.text, /Read \$& ⟦1⟧the guide⟦\/1⟧/);
    await p.locator('a').click();
    assert.ok(await p.evaluate(() => window.clicked && document.querySelector('a') === window.link));
    await article.command('restore');
    assert.equal(await p.locator('a').textContent(), 'the guide');
    await article.command('fullPage');
    await p.waitForSelector('p[data-bt-single]');
    assert.equal((await calls()).length, 3);
    await article.command('restore');
    await save({ custom: 'https://service.test/b', token: { custom: 'token-B' }, model: { custom: 'model-B' } });
    const obsolete = await submit(settings, 'This request has expired.');
    assert.equal(obsolete.cancelled, true);
    await article.command('fullPage');
    await p.waitForSelector('p[data-bt-single]');
    const changed = await calls();
    assert.equal(changed.length, 4);
    assert.equal(changed[3].path, '/b');
    assert.equal(changed[3].auth, 'Bearer token-B');
    assert.equal(changed[3].model, 'model-B');
    await p.locator('p').evaluate(el => { el.textContent = 'This sentence was updated in place.'; });
    await p.waitForFunction(() => document.querySelector('p').textContent === '译文 /b');
    await article.command('restore');
    assert.equal(await p.locator('p').textContent(), 'This sentence was updated in place.');
    await p.close();
    console.log('✓ 文档隔离、配置切换、缓存失效、链接交互、动态正文与还原');

    await save({ service: 'google', youtubeSubtitle: true, useCache: false, display: 1 });
    await worker.evaluate(() => { self.calls = []; self.hold = true; });
    let releaseOldTrack;
    await context.route('https://www.youtube.com/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/watch') return route.fulfill({
            contentType: 'text/html',
            body: '<div id="movie_player"><div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="true">CC</button></div>' +
                '<video class="html5-main-video"></video></div>',
        });
        if (url.searchParams.get('line') === 'Late track') {
            await new Promise(resolve => { releaseOldTrack = resolve; });
        }
        if (url.pathname === '/api/timedtext') return route.fulfill({
            json: { events: [{ tStartMs: 10000, dDurationMs: 4500, segs: [{ utf8: url.searchParams.get('line') }] }] },
        });
        return route.abort();
    });
    const { page, state } = await openTab('https://www.youtube.com/watch?v=first');
    await page.evaluate(() => {
        document.querySelector('video').currentTime = 12;
        window.delivered = 0;
        window.addEventListener('message', event => {
            if (event.data?.source === 'fl-yt-timedtext') window.delivered++;
        });
    });
    const track = async (v, lang, line) => {
        await page.evaluate(async params => {
            const count = window.delivered;
            await fetch('/api/timedtext?' + new URLSearchParams(params));
            return count + 1;
        }, { v, lang, line }).then(count => page.waitForFunction(n => window.delivered >= n, count));
    };
    const subtitle = page.locator('.fl-youtube-subtitle-translation');
    await track('first', 'en', 'First sentence');
    await until(async () => (await calls()).length === 1, '从第 12 秒进入 10 到 14.5 秒的字幕');
    await track('first', 'en', 'First sentence');
    await worker.evaluate(() => { self.hold = false; self.release(); });
    await until(async () => (await state()).subtitles === 'translated', '重复轨道复用任务');
    assert.equal(await subtitle.textContent(), '译文 First sentence');
    // 先请求的 XHR 晚于新轨的 fetch 返回时，不允许旧语言重新上屏。
    await page.evaluate(() => {
        window.oldTrack = new Promise(resolve => {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', '/api/timedtext?v=first&lang=fr&line=Late%20track');
            xhr.onloadend = resolve;
            xhr.send();
        });
    });
    await until(() => releaseOldTrack, '旧轨道请求进入等待');
    await track('first', 'zh-Hans', 'First sentence');
    releaseOldTrack();
    await page.evaluate(async () => {
        await window.oldTrack;
        await new Promise(requestAnimationFrame);
    });
    await until(async () => (await state()).subtitles === 'original', '切到目标语言');
    assert.equal((await calls()).length, 1);
    await page.evaluate(() => {
        history.pushState({}, '', '/watch?v=second');
        document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await page.waitForSelector('#fl-youtube-subtitle', { state: 'detached' });
    await track('first', 'en', 'Old video');
    await track('second', 'en', 'Second sentence');
    await until(async () => (await state()).subtitles === 'translated', '新视频显示新轨道');
    assert.equal(await subtitle.textContent(), '译文 Second sentence');
    assert.deepEqual((await calls()).map(item => item.text), ['First sentence', 'Second sentence']);
    await page.locator('button').evaluate(el => el.setAttribute('aria-pressed', 'false'));
    await until(async () => (await state()).subtitles === 'cc', '关闭 CC');
    assert.equal(await subtitle.isVisible(), false);
    await page.close();
    console.log('✓ YouTube 真实消息桥、句中跳转、重复到轨、换语言、换视频与关闭 CC');

    await context.route('https://demo.substack.com/**', route => route.fulfill({
        contentType: 'text/html',
        body: '<div class="video-player" style="position:relative"><video></video>' +
            '<div class="captionsContainer-example">First caption</div></div>',
    }));
    const substack = await openTab('https://demo.substack.com/p/fixture');
    const captions = substack.page.locator('.fl-youtube-subtitle-translation');
    await until(async () => (await substack.state()).subtitles === 'translated', 'Substack 可见字幕');
    assert.equal(await captions.textContent(), '译文 First caption');
    await substack.page.locator('.captionsContainer-example').evaluate(el => { el.textContent = 'Second caption'; });
    await substack.page.waitForFunction(() =>
        document.querySelector('.fl-youtube-subtitle-translation')?.textContent === '译文 Second caption');
    await substack.page.evaluate(() => {
        const video = document.querySelector('video');
        const track = video.addTextTrack('captions', 'English', 'en');
        track.mode = 'showing';
        track.addCue(new VTTCue(10, 14.5, 'Native track'));
        video.currentTime = 12;
    });
    await substack.page.waitForFunction(() =>
        document.querySelector('.fl-youtube-subtitle-translation')?.textContent === '译文 Native track');
    await save({ youtubeSubtitle: false });
    await until(async () => (await substack.state()).subtitles === 'off', '关闭 Substack 字幕');
    assert.equal(await substack.page.locator('#fl-youtube-subtitle').count(), 0);
    await substack.page.close();
    console.log('✓ Substack 可见字幕更新、原生轨道切入与关闭清理');

    // TinyTranslate 真实 Chrome MV3 Offscreen + Worker + WASM 离线全链路回归测试
    const explicitModelsDir = process.env.TINYTRANSLATE_MODELS_DIR?.trim();
    const requireModels = Boolean(explicitModelsDir) || process.env.REQUIRE_TINYTRANSLATE_MODELS === '1';
    const skipModels = !requireModels && process.env.TINYTRANSLATE_SKIP_MODELS === '1';
    const modelsDir = explicitModelsDir || '/tmp/tinytranslate-inspect/models';
    const requiredModelFiles = [
        'core.ttpack.gz',
        'en.ttpack.gz',
        'en_in.ttpack.gz',
        'zh.ttpack.gz',
        'zh_out.ttpack.gz',
    ];
    let missingModelFile = null;
    if (!skipModels) {
        for (const file of requiredModelFiles) {
            try {
                await fs.access(path.join(modelsDir, file));
            } catch {
                missingModelFile = path.join(modelsDir, file);
                break;
            }
        }
    }
    if (missingModelFile && requireModels) {
        throw new Error(`缺少 TinyTranslate 本地离线模型样本：${missingModelFile}（可通过 TINYTRANSLATE_MODELS_DIR 指定）`);
    }
    const runFullTinyTranslateWasm = !skipModels && !missingModelFile;

    const ttConfig = await save({
        service: 'tinytranslate',
        sourceLanguages: ['en'],
        to: 'zh-Hans',
        useCache: false,
        display: 0,
    });
    await settings.goto(base + 'options.html#service');
    const downloadBtn = settings.getByRole('button', { name: '下载模型' });
    await downloadBtn.waitFor({ timeout: 15_000 });
    const testBtn = settings.getByRole('button', { name: '测试翻译' });
    assert.equal(await testBtn.isDisabled(), true, '模型未就绪时应禁用测试翻译按钮');

    const localStatus = () => settings.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'getLocalModelStatus', settings: { sources: ['en'], to: 'zh-Hans' } }));
    assert.equal((await localStatus()).availability, 'downloadable');

    const manifest = await settings.evaluate(() => chrome.runtime.getManifest());
    assert.deepEqual(manifest.optional_host_permissions.sort(), ['http://127.0.0.1/*', 'http://localhost/*']);
    assert.deepEqual(manifest.host_permissions, ['https://dkaraush.github.io/tinytranslate/models/*']);
    const paceSwitch = settings.getByRole('switch', { name: '本机 SiliconPace 加速' });
    const gpuSwitch = settings.getByRole('switch', { name: '实验性 WebGPU 加速' });
    assert.equal(await paceSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(await gpuSwitch.getAttribute('aria-checked'), 'false');
    await settings.evaluate(() => {
        chrome.permissions.request = async ({ origins }) => {
            window.requestedOrigins = origins;
            return false;
        };
    });
    await settings.getByLabel('API Key').fill('test-only');
    await paceSwitch.click();
    await settings.getByText(/未获得本机访问权限/).waitFor();
    assert.deepEqual(await settings.evaluate(() => window.requestedOrigins), ['http://127.0.0.1/*']);
    assert.equal(await paceSwitch.getAttribute('aria-checked'), 'false');
    console.log('✓ 本机加速默认关闭，仅申请选中主机，拒绝授权后保持关闭');

    if (!runFullTinyTranslateWasm) {
        assert.deepEqual(errors, []);
        console.log('✓ TinyTranslate 设置页未就绪状态与测试按钮禁用校验');
        console.log('ℹ 跳过 TinyTranslate 完整 WASM 权重回归（未找到本地模型目录，可设置 TINYTRANSLATE_MODELS_DIR 启用）');
    } else {
        // 仅在测试侧监听 Service Worker -> Offscreen Port 的 translate 指令，
        // 保留 100% 真实 Offscreen + Worker + WASM 推理路径，用于核验微批次数与跨文档隔离。
        await worker.evaluate(() => {
            self.ttInferCalls = [];
            const origConnect = chrome.runtime.connect.bind(chrome.runtime);
            chrome.runtime.connect = (...args) => {
                const port = origConnect(...args);
                if (args[0]?.name === 'tinytranslate-offscreen') {
                    const origPost = port.postMessage.bind(port);
                    port.postMessage = (msg) => {
                        if (msg?.type === 'translate') {
                            self.ttInferCalls.push({
                                id: msg.id,
                                text: msg.text,
                                isHtml: Boolean(msg.isHtml),
                                src: msg.src,
                                tgt: msg.tgt,
                                beam: msg.beam,
                            });
                        }
                        return origPost(msg);
                    };
                }
                return port;
            };
        });
        const ttInferCalls = () => worker.evaluate(() => self.ttInferCalls);
        const resetTtInferCalls = () => worker.evaluate(() => { self.ttInferCalls = []; });

        const modelRequests = [];
        const serveLocalModel = async (rawUrl) => {
            const url = new URL(rawUrl);
            const file = path.basename(url.pathname);
            modelRequests.push(file);
            const fullPath = path.join(modelsDir, file);
            try {
                const body = await fs.readFile(fullPath);
                return { ok: true, body };
            } catch {
                return { ok: false, body: Buffer.from('Not Found') };
            }
        };
        await context.route('https://dkaraush.github.io/tinytranslate/models/**', async route => {
            const res = await serveLocalModel(route.request().url());
            await route.fulfill({
                status: res.ok ? 200 : 404,
                contentType: res.ok ? 'application/gzip' : 'text/plain',
                headers: {
                    'content-length': String(res.body.byteLength),
                    'access-control-allow-origin': '*',
                },
                body: res.body,
            });
        });
        // MV3 Offscreen Document 不在 Playwright 页面路由范围内，通过浏览器级 CDP Fetch 拦截保证 100% 离线提供本地 .ttpack.gz。
        await protocol.send('Fetch.enable', {
            patterns: [{ urlPattern: 'https://dkaraush.github.io/tinytranslate/models/*', requestStage: 'Request' }],
        });
        protocol.on('Fetch.requestPaused', async ({ requestId, request }) => {
            try {
                const res = await serveLocalModel(request.url);
                await protocol.send('Fetch.fulfillRequest', {
                    requestId,
                    responseCode: res.ok ? 200 : 404,
                    responseHeaders: [
                        { name: 'content-type', value: res.ok ? 'application/gzip' : 'text/plain' },
                        { name: 'content-length', value: String(res.body.byteLength) },
                        { name: 'access-control-allow-origin', value: '*' },
                    ],
                    body: res.body.toString('base64'),
                });
            } catch (error) {
                errors.push(`CDP Fetch 拦截失败: ${error instanceof Error ? error.message : String(error)}`);
                await protocol.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
            }
        });

        await downloadBtn.click();
        await until(async () => (await localStatus()).availability === 'available', 'TinyTranslate 模型下载并写入 IDB', 45_000);
        const readyStatus = await localStatus();
        assert.equal(readyStatus.availability, 'available');
        assert.ok((readyStatus.cachedBytes ?? 0) > 40_000_000, 'IDB 缓存体积应大于 40 MB');
        assert.ok(readyStatus.cachedLanguages?.includes('en') && readyStatus.cachedLanguages?.includes('zh'));
        assert.deepEqual([...modelRequests].sort(), [...requiredModelFiles].sort());
        const clearBtn = settings.getByRole('button', { name: '清除本地模型缓存' });
        await clearBtn.waitFor({ timeout: 10_000 });
        await until(async () => !(await testBtn.isDisabled()), '模型就绪后启用测试翻译按钮');

        await context.route('https://tinytranslate.test/**', route => route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<article><p>Read <a href="#local-guide" data-id="ref">the official guide</a> before starting your journey.</p></article>',
        }));
        const ttTab = await openTab('https://tinytranslate.test/article');
        const ttPage = ttTab.page;
        await ttPage.evaluate(() => {
            window.ttLink = document.querySelector('a');
            window.ttClicked = false;
            window.ttLink.addEventListener('click', e => {
                e.preventDefault();
                window.ttClicked = true;
            });
        });

        await ttTab.command('fullPage');
        await ttPage.waitForSelector('p[data-bt-single]', { timeout: 45_000 });
        const translatedParagraph = await ttPage.locator('p').textContent();
        const translatedLinkText = await ttPage.locator('a').textContent();
        assert.match(translatedParagraph ?? '', /[\u4e00-\u9fff]/, `应产出真实中文译文，实际：${translatedParagraph}`);
        assert.doesNotMatch(translatedParagraph ?? '', /<\/?[a-z][^>]*>|⟦|⟧/i, `不应泄漏 HTML 标签或占位符，实际：${translatedParagraph}`);
        assert.ok((translatedLinkText ?? '').trim().length > 0, '内联链接文本不应为空');
        await ttPage.locator('a').click();
        assert.equal(await ttPage.evaluate(() => window.ttClicked && document.querySelector('a') === window.ttLink), true, '内联 <a> 节点身份与点击事件应保留');
        assert.equal(modelRequests.length, requiredModelFiles.length, '翻译期应离线复用 IDB 缓存，不重复下载模型');

        await ttTab.command('restore');
        assert.equal(await ttPage.locator('p').textContent(), 'Read the official guide before starting your journey.');
        assert.equal(await ttPage.locator('a').textContent(), 'the official guide');
        assert.equal(await ttPage.evaluate(() => document.querySelector('a') === window.ttLink), true);

        // HN 51128948：检查实际进入 WASM 的内容，避免网址经 HTML 或降级路径送译。
        const wiki = 'https://en.wikipedia.org/wiki/Inferno_(operating_system)';
        await resetTtInferCalls();
        await ttPage.evaluate(url => {
            window.ttLink.textContent = url;
            window.ttLink.href = url;
            document.querySelector('p').replaceChildren('Inferno did: ', window.ttLink);
        }, wiki);
        await ttTab.command('fullPage');
        await ttPage.waitForSelector('p[data-bt-single]', { timeout: 45_000 });
        const urlCalls = await ttInferCalls();
        assert.ok(urlCalls.length > 0);
        for (const call of urlCalls) assert.doesNotMatch(call.text, /https?:|wikipedia|operating_system/i);
        assert.equal(await ttPage.locator('a').textContent(), wiki);
        assert.ok(await ttPage.evaluate(() => document.querySelector('a') === window.ttLink));
        await ttTab.command('restore');
        assert.equal(await ttPage.locator('p').textContent(), 'Inferno did: ' + wiki);
        await ttPage.close();

        // 1) 多短段微批翻译实测（混合纯文本短段与 ⟦1⟧ 内联链接短段）
        await resetTtInferCalls();
        const batchOriginals = [
            'Getting started with local translation.',
            'Open settings page now.',
            'Manage browser extensions safely.',
            'Read short guide first.',
            'Clear cached offline model files.',
            'Switch between light and dark themes.',
        ];
        await context.route('https://tinytranslate.test/batch', route => route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: [
                '<article>',
                '<p>Getting started with local translation.</p>',
                '<p>Open <a href="#settings" data-k="s">settings page</a> now.</p>',
                '<p>Manage browser extensions safely.</p>',
                '<p>Read <a href="#docs" data-k="d">short guide</a> first.</p>',
                '<p>Clear cached offline model files.</p>',
                '<p>Switch between light and dark themes.</p>',
                '</article>',
            ].join(''),
        }));
        const batchTab = await openTab('https://tinytranslate.test/batch');
        const batchPage = batchTab.page;
        await batchPage.evaluate(() => {
            window.batchLinks = Array.from(document.querySelectorAll('a'));
            window.batchClicks = [false, false];
            window.batchLinks.forEach((el, idx) => {
                el.addEventListener('click', e => {
                    e.preventDefault();
                    window.batchClicks[idx] = true;
                });
            });
        });

        await batchTab.command('fullPage');
        await batchPage.waitForFunction(
            () => document.querySelectorAll('p[data-bt-single]').length === 6,
            undefined,
            { timeout: 45_000 },
        );
        const batchTranslated = await batchPage.locator('p').allTextContents();
        assert.equal(batchTranslated.length, 6, '全部 6 个短段都应完成翻译');
        for (const [idx, text] of batchTranslated.entries()) {
            assert.match(text, /[\u4e00-\u9fff]/, `第 ${idx + 1} 段应产出真实中文译文，实际：${text}`);
            assert.doesNotMatch(text, /<\/?[a-z][^>]*>|⟦|⟧|\n/i, `第 ${idx + 1} 段不应泄漏 HTML、占位符或跨段换行，实际：${text}`);
        }
        assert.equal(new Set(batchTranslated.map(s => s.trim())).size, 6, `6 个不同短段的译文不应串段重复：${JSON.stringify(batchTranslated)}`);

        const batchLinkTexts = await batchPage.locator('a').allTextContents();
        assert.equal(batchLinkTexts.length, 2, '两处内联 <a> 链接都应保留');
        for (const linkText of batchLinkTexts) {
            assert.ok(linkText.trim().length > 0, '内联 <a> 文本不应为空');
        }
        await batchPage.locator('a').nth(0).click();
        await batchPage.locator('a').nth(1).click();
        assert.equal(
            await batchPage.evaluate(() => {
                const links = Array.from(document.querySelectorAll('a'));
                return links.length === 2
                    && links[0] === window.batchLinks[0]
                    && links[1] === window.batchLinks[1]
                    && window.batchClicks[0]
                    && window.batchClicks[1];
            }),
            true,
            '微批翻译后内联 <a> DOM 节点身份与点击事件应全部保留',
        );

        const batchCalls = await ttInferCalls();
        assert.ok(
            batchCalls.length > 0 && batchCalls.length < batchOriginals.length,
            `多短段微批应显著减少 WASM 推理次数（期望 < ${batchOriginals.length}，实际 ${batchCalls.length}）：${JSON.stringify(batchCalls)}`,
        );
        assert.ok(
            batchCalls.some(call => call.text.includes('\n')),
            `至少应有一笔多段合并后的 \\n 微批请求发往 WASM：${JSON.stringify(batchCalls)}`,
        );
        assert.equal(modelRequests.length, requiredModelFiles.length, '微批翻译期应持续离线复用 IDB 缓存');

        await batchTab.command('restore');
        assert.deepEqual(await batchPage.locator('p').allTextContents(), batchOriginals);
        assert.deepEqual(await batchPage.locator('a').allTextContents(), ['settings page', 'short guide']);
        await batchPage.close();
        console.log(`✓ TinyTranslate 多短段微批实测（6 段 → ${batchCalls.length} 次 WASM 推理，内联 <a> 保留与还原无泄漏）`);

        // 2) 跨文档 batchKey 隔离与单页关闭/取消隔离验证
        await resetTtInferCalls();
        const docA = await context.newPage();
        await docA.goto(base + 'options.html');
        await docA.locator('h1').first().waitFor();
        const docB = await context.newPage();
        await docB.goto(base + 'options.html');
        await docB.locator('h1').first().waitFor();

        const submitTtBatch = (page, texts) => page.evaluate(({ texts, routeId }) => Promise.all(
            texts.map((origin) => chrome.runtime.sendMessage({
                type: 'translate',
                service: 'tinytranslate',
                purpose: 'page',
                requestId: crypto.randomUUID(),
                origin,
                routeId,
                useCache: false,
            })),
        ), { texts, routeId: ttConfig.routeId });

        const docATexts = ['Apple orchard in autumn.', 'Orange juice is sweet.', 'Banana bread recipe.'];
        const docBTexts = ['Ocean waves at sunset.', 'Mountain snow in winter.', 'Forest trail map.'];
        const [docAResults, docBResults] = await Promise.all([
            submitTtBatch(docA, docATexts),
            submitTtBatch(docB, docBTexts),
        ]);
        for (const [label, list] of [['docA', docAResults], ['docB', docBResults]]) {
            assert.equal(list.length, 3, `${label} 应返回 3 条结果`);
            for (const item of list) {
                assert.equal(item.success, true, `${label} 翻译应成功：${JSON.stringify(item)}`);
                assert.match(item.result ?? '', /[\u4e00-\u9fff]/, `${label} 应返回真实中文：${JSON.stringify(item)}`);
                assert.doesNotMatch(item.result ?? '', /<\/?[a-z][^>]*>|⟦|⟧|\n/i, `${label} 不应出现串段换行或标签泄漏：${JSON.stringify(item)}`);
            }
        }
        assert.equal(
            new Set([...docAResults, ...docBResults].map(r => r.result.trim())).size,
            6,
            '两个标签页各自 3 段译文应完全独立无串扰',
        );

        const isoCalls = await ttInferCalls();
        assert.ok(isoCalls.length > 0 && isoCalls.length < 6, `同文档内应正常微批（期望 < 6，实际 ${isoCalls.length}）`);
        for (const call of isoCalls) {
            const hasA = /Apple|Orange|Banana/.test(call.text);
            const hasB = /Ocean|Mountain|Forest/.test(call.text);
            assert.notEqual(hasA && hasB, true, `跨文档 batchKey 严禁混批，发现混批载荷：${call.text}`);
        }

        // 单页关闭隔离：docA 正在翻译长段与短段时关闭 docA，docB 同批短段仍正常完成并返回中文
        const longTextA = 'WebAssembly lets developers run near-native code inside modern browsers while maintaining strong memory safety and sandboxing guarantees across complex offline neural translation pipelines.';
        const docAClosing = docA.evaluate(({ longTextA, routeId }) => Promise.all([
            chrome.runtime.sendMessage({
                type: 'translate', service: 'tinytranslate', purpose: 'page',
                requestId: crypto.randomUUID(), origin: longTextA, routeId, useCache: false,
            }),
            chrome.runtime.sendMessage({
                type: 'translate', service: 'tinytranslate', purpose: 'page',
                requestId: crypto.randomUUID(), origin: 'Queued item from closing tab.', routeId, useCache: false,
            }),
        ]), { longTextA, routeId: ttConfig.routeId }).catch(() => null);
        const docBSurvivorTexts = ['Save current document.', 'Open recent projects.', 'Check system status.'];
        const docBSurvivorPromise = submitTtBatch(docB, docBSurvivorTexts);
        await delay(25);
        await docA.close();
        await docAClosing;

        const docBSurvivorResults = await docBSurvivorPromise;
        assert.equal(docBSurvivorResults.length, 3);
        for (const item of docBSurvivorResults) {
            assert.equal(item.success, true, `另一标签页关闭不应影响 docB 返回译文：${JSON.stringify(item)}`);
            assert.match(item.result ?? '', /[\u4e00-\u9fff]/, `docB 应返回真实中文：${JSON.stringify(item)}`);
        }

        // 单条取消隔离：docB 显式 cancelTranslation 取消其中一条请求，不影响同页兄弟短段正常返回
        const cancelPair = await docB.evaluate(async ({ longTextA, routeId }) => {
            const cancelId = crypto.randomUUID();
            const keepId = crypto.randomUUID();
            const pCancel = chrome.runtime.sendMessage({
                type: 'translate', service: 'tinytranslate', purpose: 'page',
                requestId: cancelId, origin: longTextA, routeId, useCache: false,
            });
            const pKeep = chrome.runtime.sendMessage({
                type: 'translate', service: 'tinytranslate', purpose: 'page',
                requestId: keepId, origin: 'Restore default settings.', routeId, useCache: false,
            });
            await new Promise(r => setTimeout(r, 15));
            await chrome.runtime.sendMessage({ type: 'cancelTranslation', requestId: cancelId });
            const [cancelledRes, keptRes] = await Promise.all([pCancel, pKeep]);
            return { cancelledRes, keptRes };
        }, { longTextA, routeId: ttConfig.routeId });
        assert.equal(cancelPair.cancelledRes.success, false, '被取消的请求应返回失败');
        assert.equal(cancelPair.cancelledRes.cancelled, true, '被取消的请求应标记 cancelled=true');
        assert.equal(cancelPair.keptRes.success, true, `同页兄弟请求不应受取消影响：${JSON.stringify(cancelPair.keptRes)}`);
        assert.match(cancelPair.keptRes.result ?? '', /[\u4e00-\u9fff]/, `同页兄弟请求应返回真实中文：${JSON.stringify(cancelPair.keptRes)}`);
        await docB.close();
        console.log(`✓ TinyTranslate 跨文档 batchKey 隔离（${isoCalls.length} 次 WASM 推理零混批）与单页关闭/取消隔离`);

        // 新版 X 的英文回复曾被当成德语，自动检测模式下会请求未安装的语言包。
        await save({ sourceLanguages: [] });
        const xUrl = 'https://x.com/example/status/123';
        await context.route(xUrl, route => route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<main><article><div dir="auto" class="whitespace-pre-wrap letterforms-chirp" lang="en">'
                + '<span>That caused my issues? How do I make that make sense? Great article</span></div></article></main>',
        }));
        const xTab = await openTab(xUrl);
        await xTab.command('fullPage');
        await xTab.page.waitForSelector('article [data-bt-translated]');
        assert.match(await xTab.page.locator('article').textContent(), /[一-鿿]/);
        await xTab.page.close();
        await save({ sourceLanguages: ttConfig.sourceLanguages });

        // 模拟已授权但离线的回环端点。带 emoji 的单段由 WebGPU 拒绝，最终使用真实 WASM。
        await worker.evaluate(() => {
            self.paceAttempts = 0;
            chrome.permissions.contains = async ({ origins }) => origins[0] === 'http://127.0.0.1/*';
            const original = self.fetch;
            self.fetch = async (url, options) => {
                if (url === 'http://127.0.0.1:8765/v1/translate') {
                    self.paceAttempts++;
                    throw new TypeError('offline');
                }
                return original(url, options);
            };
        });
        const accelerated = await save({
            tinyTranslatePaceApi: { enabled: true, url: 'http://127.0.0.1:8765', apiKey: 'test-only' },
            tinyTranslateWebGpu: true,
        });
        const fallback = await settings.evaluate(routeId => chrome.runtime.sendMessage({
            type: 'translate', service: 'tinytranslate', purpose: 'page', requestId: crypto.randomUUID(),
            origin: 'The weather is nice today. 🌞', routeId, useCache: false,
        }), accelerated.routeId);
        assert.equal(await worker.evaluate(() => self.paceAttempts), 1);
        assert.match(fallback.result ?? '', /[一-鿿]/);
        assert.match((await localStatus()).backend, /^wasm-/);
        await save({ tinyTranslatePaceApi: ttConfig.tinyTranslatePaceApi, tinyTranslateWebGpu: false });
        console.log('✓ PaceAPI 离线且实验性 WebGPU 不支持时回退真实 WASM');

        settings.once('dialog', dialog => dialog.accept());
        await clearBtn.click();
        await until(async () => (await localStatus()).availability === 'downloadable', '清除本地模型缓存后回退未就绪', 15_000);
        const clearedStatus = await localStatus();
        assert.equal(clearedStatus.cachedBytes ?? 0, 0);
        await downloadBtn.waitFor({ timeout: 10_000 });
        await protocol.send('Fetch.disable').catch(() => {});

        assert.deepEqual(errors, []);
        console.log(`✓ TinyTranslate 真实 Chrome Offscreen+Worker+WASM 下载、离线翻译（${translatedParagraph}）、内联保留还原与清缓存`);
    }
} finally {
    await context.close();
}
