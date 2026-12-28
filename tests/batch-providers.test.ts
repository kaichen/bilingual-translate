import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '../entrypoints/config/model';
import { services } from '../entrypoints/config/option';

vi.mock('@/entrypoints/config/config', async () => {
    const { Config } = await import('../entrypoints/config/model');
    return { config: new Config() };
});

import { config } from '../entrypoints/config/config';
import { chatServices, resetChatBatchForTest } from '../entrypoints/providers/llm/chat';
import google, { resetGoogleBatchForTest } from '../entrypoints/providers/translate/google';

const fetchMock = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(config, new Config());
    resetChatBatchForTest();
    resetGoogleBatchForTest();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    resetChatBatchForTest();
    resetGoogleBatchForTest();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('云端 LLM 微批处理', () => {
    it('并发多段合并为一次请求，并按 [[n]] 标记准确回填', async () => {
        config.service = services.deepseek;
        config.token[config.service] = 'tok';
        config.model[config.service] = 'deepseek-chat';
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => ({
                choices: [{ message: { content: '[[1]]\n你好\n[[2]]\n世界\n[[3]]\n朋友' } }],
            }),
        });

        const p1 = chatServices[services.deepseek]({ origin: 'Hello' });
        const p2 = chatServices[services.deepseek]({ origin: 'World' });
        const p3 = chatServices[services.deepseek]({ origin: 'Friend' });
        await vi.advanceTimersByTimeAsync(40);

        expect(await Promise.all([p1, p2, p3])).toEqual(['你好', '世界', '朋友']);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
        expect(body.messages[0].content).toContain('[[1]]');
    });

    it('模型返回标记缺失时自动回退逐段请求', async () => {
        config.service = services.openrouter;
        config.token[config.service] = 'tok';
        config.model[config.service] = 'meta-llama/llama-3.1-8b-instruct';
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ choices: [{ message: { content: '缺少标记的乱序输出' } }] }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ choices: [{ message: { content: '译A' } }] }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({ choices: [{ message: { content: '译B' } }] }),
            });

        const p1 = chatServices[services.openrouter]({ origin: 'A' });
        const p2 = chatServices[services.openrouter]({ origin: 'B' });
        await vi.advanceTimersByTimeAsync(40);

        expect(await Promise.all([p1, p2])).toEqual(['译A', '译B']);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('单条请求不加批处理标记和额外系统指令', async () => {
        config.service = services.deepseek;
        config.token[config.service] = 'tok';
        config.model[config.service] = 'deepseek-chat';
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => ({ choices: [{ message: { content: '你好' } }] }),
        });

        const p = chatServices[services.deepseek]({ origin: 'Hello' });
        await vi.advanceTimersByTimeAsync(40);
        expect(await p).toBe('你好');
        const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
        expect(body.messages[0].content).not.toContain('[[1]]');
        expect(body.messages[1].content).not.toContain('[[1]]');
    });
});

describe('Google 翻译微批处理', () => {
    it('并发多段合并为一次 GET 请求并拆分回填', async () => {
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => [[['第一句\n⟪BT_SEP⟫\n第二句']]],
        });

        const p1 = google({ origin: 'First' });
        const p2 = google({ origin: 'Second' });
        await vi.advanceTimersByTimeAsync(30);

        expect(await Promise.all([p1, p2])).toEqual(['第一句', '第二句']);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('分隔符丢失导致条数不匹配时自动回退逐条请求', async () => {
        fetchMock
            .mockResolvedValueOnce({ ok: true, json: async () => [[['合并后丢了分隔符']]] })
            .mockResolvedValueOnce({ ok: true, json: async () => [[['一']]] })
            .mockResolvedValueOnce({ ok: true, json: async () => [[['二']]] });

        const p1 = google({ origin: 'One' });
        const p2 = google({ origin: 'Two' });
        await vi.advanceTimersByTimeAsync(30);

        expect(await Promise.all([p1, p2])).toEqual(['一', '二']);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('原文自带分隔符时直接单发，不污染批次', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => [[['保留⟪BT_SEP⟫原文']]] });

        const p = google({ origin: 'keep ⟪BT_SEP⟫ text' });
        await vi.advanceTimersByTimeAsync(30);
        expect(await p).toBe('保留⟪BT_SEP⟫原文');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
