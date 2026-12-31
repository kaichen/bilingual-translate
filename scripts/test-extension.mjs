// 使用临时 Chrome 配置，页面和网络响应全部使用本地样本，运行前先构建 MV3。
import assert from 'node:assert/strict';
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

async function until(condition, description) {
    const end = Date.now() + 8000;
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
    assert.deepEqual(errors, []);
    console.log('✓ Substack 可见字幕更新、原生轨道切入与关闭清理');
} finally {
    await context.close();
}
