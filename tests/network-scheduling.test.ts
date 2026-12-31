import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '../entrypoints/config/model';
import { services } from '../entrypoints/config/option';
import { providerTask } from '../entrypoints/providers/request';
import google from '../entrypoints/providers/translate/google';
import { chatServices } from '../entrypoints/providers/llm/chat';

const config = new Config({ service: services.google, maxConcurrentTranslations: 1 });
const fetchMock = vi.fn();
const job = (text: string, controller = new AbortController(), owner = 'doc') =>
    providerTask(config, config.service, text, owner, 'page', controller.signal);

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock.mockReset());
    config.service = services.google;
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('后台网络请求', () => {
    it('两个页面的长段和 Google 拆批回退共享实际并发上限', async () => {
        let active = 0, peak = 0;
        fetchMock.mockImplementation(async () => {
            peak = Math.max(peak, ++active);
            await new Promise(resolve => setTimeout(resolve, 5));
            active--;
            return { ok: true, json: async () => [[['单条']]] };
        });
        const all = Promise.all([
            ...Array.from({ length: 15 }, (_, n) => google(job('段落' + n))),
            ...Array.from({ length: 3 }, (_, n) => google(job('长'.repeat(1500) + n, undefined, 'other'))),
        ]);
        await vi.runAllTimersAsync();
        expect((await all).length).toBe(18);
        expect(fetchMock).toHaveBeenCalledTimes(19);
        expect(peak).toBe(1);
    });

    it('在合批窗口和等待网络名额时取消，已取消原文不会发出', async () => {
        const a = new AbortController(), b = new AbortController();
        fetchMock.mockImplementation(async () => {
            await new Promise(resolve => setTimeout(resolve, 50));
            return { ok: true, json: async () => [[['译文']]] };
        });
        const all = Promise.allSettled([google(job('长'.repeat(1300))), google(job('撤回甲', a)), google(job('撤回乙', b)), google(job('保留'))]);
        a.abort();
        await vi.advanceTimersByTimeAsync(35);
        b.abort();
        await vi.runAllTimersAsync();
        expect((await all).map(x => x.status)).toEqual(['fulfilled', 'rejected', 'rejected', 'fulfilled']);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('q')).toBe('保留');
    });

    it('批次仍有订阅时继续，最后一位离开才取消 fetch', async () => {
        const a = new AbortController(), b = new AbortController();
        fetchMock.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        }));
        const all = Promise.allSettled([google(job('甲', a)), google(job('乙', b))]);
        await vi.advanceTimersByTimeAsync(30);
        const signal = fetchMock.mock.calls[0][1].signal;
        a.abort();
        expect(signal.aborted).toBe(false);
        b.abort();
        expect(signal.aborted).toBe(true);
        expect((await all).every(x => x.status === 'rejected')).toBe(true);
    });

    it('认证错误不重试，限流等待 Retry-After 再试', async () => {
        config.service = services.custom;
        fetchMock.mockResolvedValueOnce({ ok: false, status: 401 })
            .mockResolvedValueOnce({ ok: false, status: 429, headers: new Headers({ 'Retry-After': '2' }) })
            .mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: '完成' } }] }) });
        const denied = expect(chatServices.custom(job('甲'))).rejects.toThrow('401');
        await vi.advanceTimersByTimeAsync(50);
        await denied;
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const result = chatServices.custom(job('乙'));
        await vi.advanceTimersByTimeAsync(2000);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(50);
        expect(await result).toBe('完成');
    });

    it('交互请求先于后台预取，退避期间不占用网络名额', async () => {
        const order: string[] = [];
        fetchMock.mockImplementation(async url => {
            const q = new URL(url).searchParams.get('q')!;
            order.push(q[0]);
            if (order.length === 1) return { ok: false, status: 503 };
            await new Promise(resolve => setTimeout(resolve, 5));
            return { ok: true, json: async () => [[['译文']]] };
        });
        const long = (ch: string) => job(ch.repeat(1500));
        const all = Promise.all([
            google(long('甲')), google(long('乙')),
            google({ ...long('丙'), priority: 'prefetch' }),
            google({ ...long('丁'), priority: 'interactive' }),
        ]);
        await vi.runAllTimersAsync();
        await all;
        expect(order).toEqual(['甲', '丁', '乙', '丙', '甲']);
    });

    it('等待按秒限流时取消，不再唤起重试', async () => {
        const controller = new AbortController();
        fetchMock.mockResolvedValue({ ok: false, status: 429, headers: new Headers({ 'Retry-After': '15' }) });
        const failed = expect(google(job('丢弃', controller))).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(500);
        controller.abort();
        await vi.runAllTimersAsync();
        await failed;
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
