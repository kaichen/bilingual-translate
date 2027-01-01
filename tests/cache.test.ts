import { afterEach, expect, it, vi } from 'vitest';
import { TranslationCache } from '../entrypoints/translate/cache';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('存储不可用时回退到有时限的内存缓存，按来源清理并阻止迟到写入', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('存储不可用'); } });
    const cache = new TranslationCache();
    const a = () => cache.ticket('https://a.test', 'key');
    const b = () => cache.ticket('https://b.test', 'key');
    await cache.put(a(), 'A');
    expect(await cache.get(b())).toBeUndefined();
    await cache.put(b(), 'B');
    const late = a();
    await cache.clear('https://a.test');
    await cache.put(late, '旧译文');
    expect(await cache.get(a())).toBeUndefined();
    expect(await cache.get(b())).toBe('B');
    vi.advanceTimersByTime(86400001);
    expect(await cache.get(b())).toBeUndefined();
});

it('knownKeys 水合后冷未命中跳过 IDB 读事务，put 合批非阻塞落盘且 clear 阻止待写条目复活', async () => {
    vi.useFakeTimers();
    const data = new Map<string, { key: string; value: string; expires: number }>([
        ['https://a.test\nseed', { key: 'https://a.test\nseed', value: '已存在', expires: Date.now() + 60_000 }],
    ]);
    const getCalls = vi.fn();
    const putCalls = vi.fn();
    const txCalls = vi.fn();
    const makeReq = <T,>(run: () => T) => {
        const req: any = { onsuccess: null, onerror: null, result: undefined };
        queueMicrotask(() => { req.result = run(); req.onsuccess?.(); });
        return req;
    };
    const store = {
        getAllKeys: () => makeReq(() => Array.from(data.keys())),
        get: (key: string) => { getCalls(key); return makeReq(() => data.get(key)); },
        put: (entry: { key: string; value: string; expires: number }) => { putCalls(entry.key); data.set(entry.key, entry); },
        delete: (range: any) => {
            for (const k of Array.from(data.keys())) {
                if (typeof range === 'string' ? k === range : k >= range.lo && k <= range.hi) data.delete(k);
            }
        },
        count: () => makeReq(() => data.size),
        index: () => ({ openKeyCursor: () => makeReq(() => null) }),
    };
    const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({ createIndex: () => {} }),
        transaction: () => {
            txCalls();
            const tx: any = { oncomplete: null, onabort: null, onerror: null, objectStore: () => store };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
        },
    };
    vi.stubGlobal('IDBKeyRange', { bound: (lo: string, hi: string) => ({ lo, hi }) });
    vi.stubGlobal('indexedDB', {
        open: () => {
            const req: any = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => req.onsuccess?.());
            return req;
        },
    });

    const cache = new TranslationCache();
    // 首次 get 触发水合并命中种子
    expect(await cache.get(cache.ticket('https://a.test', 'seed'))).toBe('已存在');
    expect(getCalls).toHaveBeenCalledTimes(1);

    // 冷未命中应 0 次调用 IDB store.get
    const beforeTx = txCalls.mock.calls.length;
    expect(await cache.get(cache.ticket('https://a.test', 'missing'))).toBeUndefined();
    expect(getCalls).toHaveBeenCalledTimes(1);
    expect(txCalls.mock.calls.length).toBe(beforeTx);

    // 连续 put 在 flush 前不触发写事务，且内存可立即读到
    await cache.put(cache.ticket('https://a.test', 'k1'), 'v1');
    await cache.put(cache.ticket('https://b.test', 'k2'), 'v2');
    expect(putCalls).not.toHaveBeenCalled();
    expect(await cache.get(cache.ticket('https://a.test', 'k1'))).toBe('v1');

    // clear 站点 a 后 flush 不应把 k1 写入 IDB，但 b 的 k2 应单事务落盘
    await cache.clear('https://a.test');
    await vi.advanceTimersByTimeAsync(200);
    await cache.flush();
    expect(putCalls).toHaveBeenCalledTimes(1);
    expect(putCalls).toHaveBeenCalledWith('https://b.test\nk2');
    expect(data.has('https://a.test\nk1')).toBe(false);
    expect(data.has('https://b.test\nk2')).toBe(true);
});
