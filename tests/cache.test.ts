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
