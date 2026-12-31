import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '../entrypoints/config/model';
import { services } from '../entrypoints/config/option';

import { providerTask } from '../entrypoints/providers/request';

const config = new Config();
const task = (origin: string, owner = 'doc') => providerTask(config, config.service, origin, owner, 'page');
import { chatServices } from '../entrypoints/providers/llm/chat';
import google from '../entrypoints/providers/translate/google';

const fetchMock = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(config, new Config());
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('云端 LLM 微批处理', () => {
    it('合批窗口内切换服务，旧自定义接口不能收到新令牌或原文', async () => {
        config.service = services.custom;
        config.custom = 'https://a.invalid/v1';
        config.model = { custom: 'A', deepseek: 'B' };
        config.token = { custom: 'token-A', deepseek: 'token-B' };
        const pending = chatServices.custom(task('第一份测试原文'));
        const result = Promise.allSettled([pending]);
        config.service = services.deepseek;
        config.routeId = 'next';
        await vi.advanceTimersByTimeAsync(40);
        expect(fetchMock).not.toHaveBeenCalled();
        expect((await result)[0]).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
    });

    it('模板按字面插入原文，不解释替换符', async () => {
        config.service = services.deepseek;
        config.model.deepseek = 'deepseek-chat';
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: '译文' } }] }) });
        const origin = "Price $& $$ $` $' {{to}}";
        const pending = chatServices.deepseek(task(origin));
        await vi.advanceTimersByTimeAsync(40);
        await pending;
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages[1].content).toContain(origin);
    });

    it('不同文档和设置页测试不共享提示，拆批时也不追随新的配置', async () => {
        config.service = services.deepseek;
        config.model.deepseek = 'deepseek-chat';
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: '译文' } }] }) });
        const pending = [
            chatServices.deepseek(task('甲', 'a')),
            chatServices.deepseek(task('乙', 'b')),
            chatServices.deepseek(providerTask(config, config.service, '测试', 'a', 'test')),
        ];
        await vi.advanceTimersByTimeAsync(40);
        expect(await Promise.all(pending)).toEqual(['译文', '译文', '译文']);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        for (const [, init] of fetchMock.mock.calls) expect(init.body).not.toContain('[[1]]');

        fetchMock.mockClear().mockResolvedValueOnce({
            ok: true, json: async () => {
                config.routeId = 'new-route';
                return { choices: [{ message: { content: '无标记' } }] };
            },
        });
        const split = Promise.allSettled([chatServices.deepseek(task('丙')), chatServices.deepseek(task('丁'))]);
        await vi.advanceTimersByTimeAsync(40);
        expect((await split).every(r => r.status === 'rejected')).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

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

        const p1 = chatServices[services.deepseek](task('Hello'));
        const p2 = chatServices[services.deepseek](task('World'));
        const p3 = chatServices[services.deepseek](task('Friend'));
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

        const p1 = chatServices[services.openrouter](task('A'));
        const p2 = chatServices[services.openrouter](task('B'));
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

        const p = chatServices[services.deepseek](task('Hello'));
        await vi.advanceTimersByTimeAsync(40);
        expect(await p).toBe('你好');
        const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
        expect(body.messages[0].content).not.toContain('[[1]]');
        expect(body.messages[1].content).not.toContain('[[1]]');
    });
});

describe('Google 翻译微批处理', () => {
    beforeEach(() => { config.service = services.google; });
    it('并发多段合并为一次 GET 请求并拆分回填', async () => {
        fetchMock.mockResolvedValue({
            ok: true,
            json: async () => [[['第一句\n⟪BT_SEP⟫\n第二句']]],
        });

        const p1 = google(task('First'));
        const p2 = google(task('Second'));
        await vi.advanceTimersByTimeAsync(30);

        expect(await Promise.all([p1, p2])).toEqual(['第一句', '第二句']);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('分隔符丢失导致条数不匹配时自动回退逐条请求', async () => {
        fetchMock
            .mockResolvedValueOnce({ ok: true, json: async () => [[['合并后丢了分隔符']]] })
            .mockResolvedValueOnce({ ok: true, json: async () => [[['一']]] })
            .mockResolvedValueOnce({ ok: true, json: async () => [[['二']]] });

        const p1 = google(task('One'));
        const p2 = google(task('Two'));
        await vi.advanceTimersByTimeAsync(30);

        expect(await Promise.all([p1, p2])).toEqual(['一', '二']);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('原文自带分隔符时直接单发，不污染批次', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => [[['保留⟪BT_SEP⟫原文']]] });

        const p = google(task('keep ⟪BT_SEP⟫ text'));
        await vi.advanceTimersByTimeAsync(30);
        expect(await p).toBe('保留⟪BT_SEP⟫原文');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
