import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundMessage, TranslateRequest } from '../entrypoints/utils/messages';
vi.mock('@/entrypoints/config/config', async () => {
    const { Config } = await import('../entrypoints/config/model');
    return { config: new Config({ service: 'chromeGemma', sourceLanguages: ['en'] }), configAvailable: true, configReady: Promise.resolve() };
});
import { chromeAI } from '../entrypoints/providers/translate/chrome-builtin-ai';
import { config } from '../entrypoints/config/config';
import { _service } from '../entrypoints/providers/service';

let handler: (message: BackgroundMessage | TranslateRequest, sender: chrome.runtime.MessageSender) => Promise<unknown>;
let removed: (id: number) => void;
async function setup() {
    vi.stubGlobal('defineBackground', (options: { main: () => void }) => { options.main(); return options; });
    vi.stubGlobal('browser', {
        contextMenus: undefined,
        runtime: { onMessage: { addListener: (fn: typeof handler) => { handler = fn; } } },
        tabs: {
            onActivated: { addListener: vi.fn() }, onUpdated: { addListener: vi.fn() },
            onRemoved: { addListener: (fn: typeof removed) => { removed = fn; } },
        },
    });
    await import('../entrypoints/background');
}
const sender = (id = 1, documentId = 'document') => ({ tab: { id }, frameId: 0, documentId } as chrome.runtime.MessageSender);
const request: TranslateRequest = { type: 'translate', purpose: 'page', routeId: 'initial', service: 'chromeGemma', origin: 'Hello', requestId: 'req' };
afterEach(() => { config.service = 'chromeGemma'; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Chrome 后台消息', () => {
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
});
