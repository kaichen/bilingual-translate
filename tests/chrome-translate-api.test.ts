import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Storage } from 'happy-dom';
import { Config } from '../entrypoints/config/model';
import { services } from '../entrypoints/config/option';
vi.mock('@/entrypoints/config/config', async () => {
    const { Config } = await import('../entrypoints/config/model');
    return { config: new Config() };
});
vi.mock('webextension-polyfill', () => ({ default: { runtime: { sendMessage: vi.fn() } } }));
vi.mock('@wxt-dev/storage', () => ({ storage: { setItem: vi.fn() } }));
vi.mock('../entrypoints/utils/common', () => ({ shouldSkipTranslation: () => false }));
vi.mock('../entrypoints/ui/tip', () => ({ sendSuccessMessage: vi.fn() }));
import browser from 'webextension-polyfill';
import { config } from '../entrypoints/config/config';
import { sendSuccessMessage } from '../entrypoints/ui/tip';
import { cancelAllTranslations, translateText } from '../entrypoints/translate/translateApi';
import { buildKey } from '../entrypoints/translate/cache-key';

const send = vi.mocked(browser.runtime.sendMessage);
beforeEach(() => {
    Object.assign(config, new Config({ service: services.chromeGemma }));
    send.mockReset();
    vi.stubGlobal('localStorage', new Storage());
});
afterEach(() => { cancelAllTranslations(); vi.unstubAllGlobals(); });

describe('Chrome 翻译管线', () => {
    it('发送引擎/语言快照和推理时限，解包成功结果', async () => {
        send.mockResolvedValue({ success: true, result: '你好' });
        expect(await translateText('Hello', '标题', { useCache: false, timeout: 500 })).toBe('你好');
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            type: 'translate', origin: 'Hello', requestId: expect.any(String), timeout: 500,
            service: services.chromeGemma, purpose: 'page', routeId: 'initial',
        }));
    });

    it('模型不可用不重试；云端服务仍按原策略重试', async () => {
        send.mockResolvedValue({ success: false, error: '模型不可用' });
        await expect(translateText('Hello', '', { useCache: false, retryDelay: 0 })).rejects.toThrow('模型不可用');
        expect(send).toHaveBeenCalledTimes(1);
        config.service = services.deepseek;
        send.mockReset().mockResolvedValueOnce({ success: false, error: '网络失败', retryable: true }).mockResolvedValueOnce({ success: true, result: '你好' });
        expect(await translateText('Hello', '', { useCache: false, retryDelay: 0, maxRetries: 1 })).toBe('你好');
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('取消发送当前活跃请求编号，同时拒绝未发送的排队请求', async () => {
        // 原生翻译逐段串行，第二个请求留在页面队列里
        config.service = services.chromeTranslator;
        let complete!: (response: unknown) => void;
        send.mockImplementation(message => (message as { type?: string }).type === 'cancelTranslation'
            ? Promise.resolve({ success: true }) : new Promise(resolve => { complete = resolve; }));
        const first = translateText('Hello', '', { useCache: false });
        const pending = translateText('World', '', { useCache: false });
        const firstRejected = expect(first).rejects.toThrow('取消');
        const pendingRejected = expect(pending).rejects.toThrow('取消');
        const requestId = (send.mock.calls[0][0] as { requestId: string }).requestId;
        cancelAllTranslations();
        expect(send).toHaveBeenCalledWith({ type: 'cancelTranslation', requestId });
        complete({ success: false, error: '翻译已取消', cancelled: true });
        await firstRejected;
        await pendingRejected;
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('大模型请求等待超过 3 秒提示一次；及时返回或原生翻译引擎不提示', async () => {
        vi.useFakeTimers();
        try {
            let complete!: (response: unknown) => void;
            send.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
            config.service = services.chromeTranslator;
            const native = translateText('Hello', '', { useCache: false });
            await vi.advanceTimersByTimeAsync(5000);
            complete({ success: true, result: '你好' });
            await native;
            config.service = services.chromeGemma;
            const fast = translateText('Hello', '', { useCache: false });
            await vi.advanceTimersByTimeAsync(1000);
            complete({ success: true, result: '你好' });
            await fast;
            await vi.advanceTimersByTimeAsync(5000);
            expect(sendSuccessMessage).not.toHaveBeenCalled();
            const slow = translateText('Hello', '', { useCache: false });
            await vi.advanceTimersByTimeAsync(3000);
            expect(sendSuccessMessage).toHaveBeenCalledTimes(1);
            complete({ success: true, result: '你好' });
            await slow;
        } finally {
            vi.useRealTimers();
        }
    });

    it('在切换引擎后完成的结果不写入新引擎缓存', async () => {
        let complete!: (response: unknown) => void;
        send.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
        const result = translateText('Hello', '');
        config.service = services.chromeTranslator;
        complete({ success: true, result: '你好' });
        expect(await result).toBe('你好');
        expect(localStorage.length).toBe(0);
    });

    it('指定服务时请求带上该服务，缓存按实际使用的服务读写', async () => {
        config.service = services.deepseek;
        send.mockResolvedValue({ success: true, result: '你好' });
        expect(await translateText('Hello', '标题', { service: services.microsoft })).toBe('你好');
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'subtitle', origin: 'Hello', service: services.microsoft }));
        expect(localStorage.getItem(buildKey('Hello', { ...config, service: services.microsoft }))).toBe('你好');
        expect(localStorage.getItem(buildKey('Hello', config))).toBeNull();
        // 再次按微软翻译命中缓存；按当前配置的服务翻译不会读到微软的译文
        expect(await translateText('Hello', '标题', { service: services.microsoft })).toBe('你好');
        expect(send).toHaveBeenCalledTimes(1);
        send.mockResolvedValue({ success: true, result: '您好' });
        expect(await translateText('Hello', '标题')).toBe('您好');
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ purpose: 'page', origin: 'Hello', service: services.deepseek }));
    });

    it('指定 Chrome 本地翻译时按它的引擎发原生请求', async () => {
        send.mockResolvedValue({ success: true, result: '你好' });
        await translateText('Hello', '', { useCache: false, service: services.chromeTranslator });
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ service: services.chromeTranslator }));
    });

    it('相同原文并发请求只发一次（singleflight），部分取消不影响其余调用方，全部取消才中止底层', async () => {
        config.service = services.deepseek;
        let resolveReq!: (value: unknown) => void;
        send.mockImplementation(() => new Promise(resolve => { resolveReq = resolve; }));

        const c1 = new AbortController();
        const c2 = new AbortController();
        const p1 = translateText('Same text', '标题', { signal: c1.signal, useCache: false });
        const p2 = translateText('Same text', '标题', { signal: c2.signal, useCache: false });
        expect(send).toHaveBeenCalledTimes(1);

        const p1Rejected = expect(p1).rejects.toThrow('取消');
        c1.abort();
        await p1Rejected;
        resolveReq({ success: true, result: '同一译文' });
        expect(await p2).toBe('同一译文');

        // 两个调用方全部取消时中止底层原生请求
        config.service = services.chromeTranslator;
        send.mockReset().mockImplementation(message => (message as { type?: string }).type === 'cancelTranslation'
            ? Promise.resolve({ success: true }) : new Promise(() => {}));
        const a1 = new AbortController();
        const a2 = new AbortController();
        const n1 = translateText('Both cancel', '', { signal: a1.signal, useCache: false });
        const n2 = translateText('Both cancel', '', { signal: a2.signal, useCache: false });
        const n1Rejected = expect(n1).rejects.toThrow('取消');
        const n2Rejected = expect(n2).rejects.toThrow('取消');
        const requestId = (send.mock.calls[0][0] as { requestId: string }).requestId;
        a1.abort();
        expect(send).not.toHaveBeenCalledWith({ type: 'cancelTranslation', requestId });
        a2.abort();
        expect(send).toHaveBeenCalledWith({ type: 'cancelTranslation', requestId });
        await Promise.all([n1Rejected, n2Rejected]);
    });

    it('localStorage 配额满抛 QuotaExceededError 时仍返回译文且不触发重试', async () => {
        config.service = services.deepseek;
        send.mockResolvedValue({ success: true, result: '成功译文' });
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        });
        try {
            expect(await translateText('Quota test', '', { retryDelay: 0, maxRetries: 2 })).toBe('成功译文');
            expect(send).toHaveBeenCalledTimes(1);
        } finally {
            setItemSpy.mockRestore();
        }
    });
});
