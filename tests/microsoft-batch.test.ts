import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '../entrypoints/config/model';

import { providerTask } from '../entrypoints/providers/request';

const config = new Config();
const task = (origin: string, owner = 'doc') => providerTask(config, config.service, origin, owner, 'page');
import microsoft, {
    MICROSOFT_BATCH_MAX_ITEMS,
    resetMicrosoftStateForTest,
} from '../entrypoints/providers/translate/microsoft';

const microsoftTranslate = (origin: string) => microsoft(providerTask(config, config.service, origin, 'doc', 'input'));

function makeJwt(expOffsetSec: number, tag = 'tok'): string {
    const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expOffsetSec, tag }));
    return `${header}.${payload}.sig`;
}

const fetchMock = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(config, new Config({ inputBoxTranslationTrigger: 'triple_space', inputBoxTranslationTarget: 'zh-Hans' }));
    resetMicrosoftStateForTest();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    resetMicrosoftStateForTest();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('微软翻译 JWT 缓存与微批处理', () => {
    it('并发请求共享同一次 auth 拉取，并在未过期期间复用缓存 JWT', async () => {
        const jwt = makeJwt(600, 'cached');
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url.includes('/translate/auth')) {
                return { ok: true, text: async () => jwt };
            }
            const body = JSON.parse(String(init?.body)) as Array<{ Text: string }>;
            return {
                ok: true,
                json: async () => body.map(item => ({ translations: [{ text: `译:${item.Text}` }] })),
            };
        });

        const [a, b, c] = await Promise.all([
            microsoftTranslate('One'),
            microsoftTranslate('Two'),
            microsoftTranslate('Three'),
        ]);
        expect([a, b, c]).toEqual(['译:One', '译:Two', '译:Three']);
        const authCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/translate/auth'));
        expect(authCalls).toHaveLength(1);

        // 再次调用应直接复用缓存 JWT，不再请求 auth
        expect(await microsoftTranslate('Four')).toBe('译:Four');
        expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/translate/auth'))).toHaveLength(1);
    });

    it('窗口内并发调用合并为一次批量 POST，并按序返回各自译文', async () => {
        const jwt = makeJwt(600);
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url.includes('/translate/auth')) return { ok: true, text: async () => jwt };
            const body = JSON.parse(String(init?.body)) as Array<{ Text: string }>;
            return {
                ok: true,
                json: async () => body.map(item => ({ translations: [{ text: `中:${item.Text}` }] })),
            };
        });

        const p1 = microsoft(task('Hello'));
        const p2 = microsoft(task('World'));
        const p3 = microsoft(task('Again'));
        await vi.advanceTimersByTimeAsync(30);

        expect(await Promise.all([p1, p2, p3])).toEqual(['中:Hello', '中:World', '中:Again']);
        const postCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/translate?'));
        expect(postCalls).toHaveLength(1);
        expect(JSON.parse(String(postCalls[0][1].body))).toEqual([
            { Text: 'Hello' },
            { Text: 'World' },
            { Text: 'Again' },
        ]);
    });

    it('达到批大小上限或字符上限时立即切批发送', async () => {
        const jwt = makeJwt(600);
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url.includes('/translate/auth')) return { ok: true, text: async () => jwt };
            const body = JSON.parse(String(init?.body)) as Array<{ Text: string }>;
            return {
                ok: true,
                json: async () => body.map(item => ({ translations: [{ text: `T:${item.Text}` }] })),
            };
        });

        const items = Array.from({ length: MICROSOFT_BATCH_MAX_ITEMS + 2 }, (_, i) => microsoft(task(`s${i}`)));
        await vi.advanceTimersByTimeAsync(30);
        const results = await Promise.all(items);
        expect(results).toHaveLength(MICROSOFT_BATCH_MAX_ITEMS + 2);
        const postCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/translate?'));
        expect(postCalls).toHaveLength(2);
        expect(JSON.parse(String(postCalls[0][1].body))).toHaveLength(MICROSOFT_BATCH_MAX_ITEMS);
        expect(JSON.parse(String(postCalls[1][1].body))).toHaveLength(2);
    });

    it('不同目标语言不会混入同一批', async () => {
        const jwt = makeJwt(600);
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url.includes('/translate/auth')) return { ok: true, text: async () => jwt };
            const body = JSON.parse(String(init?.body)) as Array<{ Text: string }>;
            return {
                ok: true,
                json: async () => body.map(item => ({ translations: [{ text: `${url.includes('to=ja') ? 'JA' : 'ZH'}:${item.Text}` }] })),
            };
        });

        config.to = 'zh-Hans';
        const pZh = microsoft(task('Hello'));
        config.to = 'ja';
        const pJa = microsoft(task('World'));
        await vi.advanceTimersByTimeAsync(30);

        expect(await Promise.all([pZh, pJa])).toEqual(['ZH:Hello', 'JA:World']);
        const postCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/translate?'));
        expect(postCalls).toHaveLength(2);
    });

    it('遇到 401 时失效缓存 JWT、重新拉取 auth 并重试一次成功', async () => {
        let authCount = 0;
        const jwt1 = makeJwt(600, 'expired-on-server');
        const jwt2 = makeJwt(600, 'fresh');
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (url.includes('/translate/auth')) {
                authCount++;
                return { ok: true, text: async () => (authCount === 1 ? jwt1 : jwt2) };
            }
            const authHeader = (init?.headers as Record<string, string>).Authorization;
            if (authHeader === `Bearer ${jwt1}`) {
                return { ok: false, status: 401, statusText: 'Unauthorized', text: async () => 'expired' };
            }
            const body = JSON.parse(String(init?.body)) as Array<{ Text: string }>;
            return {
                ok: true,
                json: async () => body.map(item => ({ translations: [{ text: `OK:${item.Text}` }] })),
            };
        });

        expect(await microsoftTranslate('Hello')).toBe('OK:Hello');
        expect(authCount).toBe(2);
    });
});
