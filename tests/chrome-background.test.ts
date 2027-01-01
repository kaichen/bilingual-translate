import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundMessage, TranslateRequest } from '../entrypoints/utils/messages';
vi.mock('@/entrypoints/config/store', async () => {
    const { Config } = await import('../entrypoints/config/model');
    return { config: new Config({ service: 'chromeGemma', sourceLanguages: ['en'] }), configAvailable: true, configReady: Promise.resolve() };
});
import { chromeAI } from '../entrypoints/providers/translate/chrome-builtin-ai';
import { tinyTranslateHost } from '../entrypoints/providers/tinytranslate/host';
import { config } from '../entrypoints/config/store';
import { _service } from '../entrypoints/providers/service';
import { PROVIDERS } from '../entrypoints/providers/registry';
import { Config } from '../entrypoints/config/model';

let handler: (message: BackgroundMessage | TranslateRequest, sender: chrome.runtime.MessageSender) => Promise<unknown>;
let removed: (id: number) => void;
async function setup() {
    vi.stubGlobal('defineBackground', (options: { main: () => void }) => { options.main(); return options; });
    vi.stubGlobal('browser', {
        contextMenus: undefined,
        runtime: { getURL: () => 'chrome-extension://test/', onMessage: { addListener: (fn: typeof handler) => { handler = fn; } } },
        tabs: {
            onActivated: { addListener: vi.fn() }, onUpdated: { addListener: vi.fn() },
            onRemoved: { addListener: (fn: typeof removed) => { removed = fn; } },
        },
    });
    await import('../entrypoints/background');
}
const sender = (id = 1, documentId = 'document') => ({ tab: { id }, frameId: 0, documentId } as chrome.runtime.MessageSender);
const request: TranslateRequest = { type: 'translate', purpose: 'page', routeId: 'initial', service: 'chromeGemma', origin: 'Hello', requestId: 'req' };
afterEach(() => {
    Object.assign(config, new Config({ service: 'chromeGemma', sourceLanguages: ['en'] }));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('Chrome 后台消息', () => {
    it.each(PROVIDERS)('$name 只收到编号，命中缓存也只恢复当前请求的网址', async ({ name }) => {
        await setup();
        config.service = name;
        config.model[name] = 'test-model';
        config.token[name] = 'test-token';
        config.custom = 'https://service.test/translate';
        const send = vi.spyOn(_service, name).mockImplementation(async task => task.origin.replace('Read', '阅读'));
        const doc = { ...sender(), url: 'https://docs.test/page' };
        const submit = (origin: string) => handler({ ...request, service: name, origin, useCache: true }, doc);
        for (const url of ['https://one.test/a?q=$&x=2#A', 'www.two.test/Notes']) {
            expect(await submit('Read ' + url)).toEqual({ success: true, result: '阅读 ' + url });
        }
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0].origin).toBe('Read ⟦1⟧');
    });

    it.each(['input', 'subtitle'] as const)('%s 直发消息也隐藏网址，纯网址不调用服务', async purpose => {
        await setup();
        config.service = 'microsoft';
        config.inputBoxTranslationTrigger = 'triple_space';
        config.youtubeSubtitle = true;
        const send = vi.spyOn(_service, 'microsoft').mockResolvedValue('阅读 ⟦1⟧');
        const submit = (origin: string) => handler({ ...request, service: 'microsoft', purpose, origin }, sender());
        const url = 'https://docs.test/Case?key=1&b=2#part';
        expect(await submit(url)).toEqual({ success: true, result: url });
        expect(await submit('Read ' + url)).toEqual({ success: true, result: '阅读 ' + url });
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0].origin).toBe('Read ⟦1⟧');
    });

    it('网页不能读取或提交完整配置，站点自动翻译只返回当前页的决定', async () => {
        await setup();
        config.autoTranslateDomains = ['docs.test'];
        const doc = { ...sender(), url: 'https://docs.test/article' };
        const view = await handler({ type: 'getPagePreferences' }, doc);
        expect(view).toMatchObject({ autoTranslate: true });
        expect(view).not.toHaveProperty('token');
        expect(view).not.toHaveProperty('autoTranslateDomains');
        expect(await handler({ type: 'savePreferences', patch: { service: 'google' } }, doc))
            .toMatchObject({ success: false, error: '设置只能由扩展页面修改' });
        config.autoTranslateDomains = [];
    });

    it('只在启用后探测 PaceAPI，浏览器缺包时网页只收到就绪结果', async () => {
        await setup();
        const original = config.tinyTranslatePaceApi;
        config.service = 'tinytranslate';
        config.sourceLanguages = ['en'];
        config.to = 'zh-Hans';
        const query: BackgroundMessage = { type: 'getLocalModelStatus', settings: { sources: ['en'], to: 'zh-Hans' } };
        const doc = { ...sender(), url: 'https://docs.test/' };
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({
            ready: true, sources: ['en'], targets: ['zh'], models_dir: '/private/models',
        })));
        vi.stubGlobal('fetch', fetch);
        vi.stubGlobal('chrome', { permissions: { contains: async () => true } });
        vi.spyOn(tinyTranslateHost, 'getStatus').mockImplementation(async () => ({
            availability: 'downloadable', message: '缺少模型',
        }));
        try {
            await handler(query, doc);
            expect(fetch).not.toHaveBeenCalled();
            config.tinyTranslatePaceApi = { ...original, enabled: true, apiKey: 'secret' };
            expect(await handler(query, doc)).toEqual({ availability: 'available', message: '本地翻译已就绪' });
            expect(fetch.mock.calls[0][0]).toBe(original.url + '/v1/translate/status');
            const options = { ...sender(), url: 'chrome-extension://test/options.html' };
            expect(await handler(query, options)).toMatchObject({ paceReady: true, browserNeedsDownload: true });
            expect(await handler({ ...query, settings: { sources: ['ja'], to: 'zh-Hans' } }, options))
                .toMatchObject({ paceReady: false, availability: 'downloadable' });
        } finally {
            config.tinyTranslatePaceApi = original;
        }
    });

    it('按后台验证后的语言快照与文档归属执行原生请求', async () => {
        await setup();
        vi.spyOn(chromeAI, 'translate').mockResolvedValue('你好');
        expect(await handler(request, sender())).toEqual({ success: true, result: '你好' });
        expect(chromeAI.translate).toHaveBeenCalledWith(request.origin, { engine: 'prompt', sources: ['en'], to: 'zh-Hans' }, expect.any(AbortSignal), undefined, expect.stringContaining('document'));
    });

    it('仅当前页面可取消自己的原生请求，返回取消状态', async () => {
        await setup();
        let signal: AbortSignal | undefined;
        vi.spyOn(chromeAI, 'translate').mockImplementation((_text, _settings, input) => new Promise((_resolve, reject) => {
            signal = input;
            input.addEventListener('abort', () => reject(input.reason), { once: true });
        }));
        const response = handler(request, sender());
        await vi.waitFor(() => expect(signal).toBeDefined());
        await handler({ type: 'cancelTranslation', requestId: 'req' }, sender(2));
        expect(signal!.aborted).toBe(false);
        await handler({ type: 'cancelTranslation', requestId: 'req' }, sender(1, 'other-document'));
        expect(signal!.aborted).toBe(false);
        await handler({ type: 'cancelTranslation', requestId: 'req' }, sender());
        expect(await response).toEqual({ success: false, error: '翻译已取消', cancelled: true, retryable: false });
    });

    it('关闭标签页时中止该页的原生推理', async () => {
        await setup();
        vi.spyOn(chromeAI, 'translate').mockImplementation((_text, _settings, input) => new Promise((_resolve, reject) => {
            input.addEventListener('abort', () => reject(input.reason), { once: true });
        }));
        const response = handler(request, sender(15));
        await vi.waitFor(() => expect(chromeAI.translate).toHaveBeenCalled());
        removed(15);
        expect(await response).toEqual({ success: false, error: '页面已关闭', cancelled: true, retryable: false });
    });

    it('按页面声明和已生效的配置分发，拒绝过时的服务、版本与未知协议', async () => {
        await setup();
        config.service = 'google';
        const send = vi.spyOn(_service, 'google').mockResolvedValue('云端译文');
        const cloud = { ...request, service: 'google' };
        expect(await handler(cloud, sender())).toEqual({ success: true, result: '云端译文' });
        expect(send.mock.calls[0][0].batchKey).toContain('1:0:document');
        expect(await handler({ ...cloud, service: 'microsoft' }, sender())).toMatchObject({ success: false });
        expect(await handler({ ...cloud, routeId: 'old' }, sender())).toMatchObject({ success: false });
        expect(await handler({ origin: 'Hello' } as TranslateRequest, sender())).toMatchObject({ success: false });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('云端等待和发送共享截止时间，超时中止 fetch 并与用户撤销区分', async () => {
        await setup();
        config.service = 'google';
        const abort = vi.fn();
        vi.stubGlobal('fetch', vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => { abort(); reject(signal.reason); });
        })));
        const result = await handler({ ...request, service: 'google', origin: 'long '.repeat(300), timeout: 50 }, sender());
        expect(result).toMatchObject({ success: false, cancelled: false, retryable: true, error: '翻译请求超时' });
        expect(abort).toHaveBeenCalledOnce();
    });

    it('关闭输入翻译时拒绝输入框消息，开启后按本机目标语言独立请求', async () => {
        await setup();
        const input: TranslateRequest = { ...request, purpose: 'input', service: 'microsoft' };
        const send = vi.spyOn(_service, 'microsoft').mockResolvedValue('draft');
        expect(await handler(input, sender())).toMatchObject({ success: false });
        expect(send).not.toHaveBeenCalled();
        config.inputBoxTranslationTrigger = 'triple_space';
        try {
            expect(await handler(input, sender())).toEqual({ success: true, result: 'draft' });
            expect(send.mock.calls[0][0]).toMatchObject({ purpose: 'input', priority: 'interactive', route: { to: 'en' } });
        } finally {
            config.inputBoxTranslationTrigger = 'disabled';
        }
    });

    it('仅扩展页面可触发本地模型下载与缓存清除，网页只能查询当前配置的就绪状态', async () => {
        await setup();
        const webSender = { ...sender(), url: 'https://docs.test/article' } as chrome.runtime.MessageSender;
        const optionsSender = { ...sender(), url: 'chrome-extension://test/options.html' } as chrome.runtime.MessageSender;

        const initSpy = vi.spyOn(tinyTranslateHost, 'initialize').mockResolvedValue();
        const clearSpy = vi.spyOn(tinyTranslateHost, 'clearCache').mockResolvedValue();
        const statusSpy = vi.spyOn(tinyTranslateHost, 'getStatus').mockResolvedValue({
            availability: 'available',
            message: '本地模型已就绪',
            backend: 'webgpu', backendLabel: 'WebGPU（实验）',
            cachedBytes: 52_000_000,
            cachedLanguages: ['en', 'zh'],
        });

        expect(await handler({ type: 'initializeLocalModel', settings: { sources: ['en'], to: 'zh-Hans' } }, webSender))
            .toMatchObject({ success: false, error: '本地模型只能由扩展页面下载' });
        expect(await handler({ type: 'clearLocalModelCache' }, webSender))
            .toMatchObject({ success: false, error: '本地模型缓存只能由扩展页面清除' });
        expect(initSpy).not.toHaveBeenCalled();
        expect(clearSpy).not.toHaveBeenCalled();

        // 网页查询时忽略其伪造的 settings，并隐藏本地缓存体积与语言清单
        config.sourceLanguages = ['en'];
        config.to = 'zh-Hans';
        const webStatus = await handler({ type: 'getLocalModelStatus', settings: { sources: ['fr'], to: 'de' } }, webSender);
        expect(webStatus).toEqual({ availability: 'available', message: '本地模型已就绪' });
        expect(statusSpy).toHaveBeenLastCalledWith({ sources: ['en'], to: 'zh-Hans' });

        // 扩展设置页允许下载、清理与读取完整进度/缓存详情
        statusSpy.mockResolvedValueOnce({
            availability: 'downloading',
            progress: 42,
            message: '正在下载 core.ttpack（1/5）…',
            detail: '10.0 MiB / 24.2 MiB',
        });
        const downloadingStatus = await handler({ type: 'getLocalModelStatus', settings: { sources: ['en'], to: 'zh-Hans' } }, optionsSender);
        expect(downloadingStatus).toMatchObject({ availability: 'downloading', progress: 42, detail: '10.0 MiB / 24.2 MiB' });

        const extStatus = await handler({ type: 'getLocalModelStatus', settings: { sources: ['ja'], to: 'zh-Hans' } }, optionsSender);
        expect(extStatus).toMatchObject({ backend: 'webgpu', backendLabel: 'WebGPU（实验）', availability: 'available', cachedBytes: 52_000_000, cachedLanguages: ['en', 'zh'] });
        expect(statusSpy).toHaveBeenLastCalledWith({ sources: ['ja'], to: 'zh-Hans' });

        expect(await handler({ type: 'initializeLocalModel', settings: { sources: ['en'], to: 'zh-Hans' } }, optionsSender))
            .toEqual({ success: true });
        expect(initSpy).toHaveBeenCalledWith({ sources: ['en'], to: 'zh-Hans' });

        expect(await handler({ type: 'clearLocalModelCache' }, optionsSender)).toEqual({ success: true });
        expect(clearSpy).toHaveBeenCalledOnce();
    });

    it('TinyTranslate 翻译请求按本机模式路由到 tinyTranslateHost，不触发云端外层超时定时器', async () => {
        await setup();
        config.service = 'tinytranslate';
        config.sourceLanguages = ['en'];
        config.to = 'zh-Hans';
        const translateSpy = vi.spyOn(tinyTranslateHost, 'translate').mockResolvedValue('你好世界');

        const result = await handler(
            { ...request, service: 'tinytranslate', origin: 'Hello world', timeout: 12_000 },
            sender(),
        );
        expect(result).toEqual({ success: true, result: '你好世界' });
        expect(translateSpy).toHaveBeenCalledOnce();
        expect(translateSpy.mock.calls[0][0]).toMatchObject({
            origin: 'Hello world',
            purpose: 'page',
            timeout: 12_000,
            route: { service: 'tinytranslate', sources: ['en'], to: 'zh-Hans' },
        });
    });
});
