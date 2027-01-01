import { afterEach, describe, expect, it, vi } from "vitest";
import { Config, patchConfig } from "../entrypoints/config/model";
import { defaultOption, services } from "../entrypoints/config/option";

const stored = {
    on: true,
    from: "auto",
    to: "ja",
    service: "newapi",
    display: 0,
    count: 42,
    theme: "dark",
    custom: "https://translator.example/v1/chat/completions",
    newApiUrl: "https://removed.example",
    youdaoAppKey: "removed-key",
    tencentSecretKey: "removed-secret",
    token: { newapi: "removed-token", [services.deepseek]: "saved-token" },
    model: { newapi: "old-model", [services.deepseek]: "deepseek-reasoner" },
    customModel: { newapi: "old-model", [services.custom]: "my-model" },
    proxy: { newapi: "https://removed.example", [services.openrouter]: "https://proxy.example" },
    system_role: { newapi: "old-system", [services.deepseek]: "saved-system" },
    user_role: { newapi: "old-user", [services.deepseek]: "saved-user" },
};

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe("Config — 载入保留服务的配置", () => {
    it("旧服务回到默认服务，保留通用设置与现有服务的凭据", () => {
        const c = new Config(stored);
        expect(c.service).toBe(defaultOption.service);
        expect(c).toMatchObject({ to: "ja", display: 0, count: 42, theme: "dark", custom: stored.custom });
        expect(c.token).toEqual({ [services.deepseek]: "saved-token" });
        expect(c.model).toEqual({ [services.deepseek]: "deepseek-reasoner" });
        expect(c.customModel).toEqual({ [services.custom]: "my-model" });
        expect(c.proxy).toEqual({ [services.openrouter]: "https://proxy.example" });
        expect(c.system_role).toEqual({ [services.deepseek]: "saved-system" });
        expect(c.user_role).toEqual({ [services.deepseek]: "saved-user" });
        expect(JSON.stringify(c)).not.toMatch(/newApiUrl|newapi|youdaoAppKey|tencentSecretKey/);
    });

    it.each(Object.values(services))("已选中的 %s 保持不变", (service) => {
        expect(new Config({ ...stored, service }).service).toBe(service);
    });

    it('旧配置的单个源语言迁移为原文语言列表', () => {
        expect(new Config(stored).sourceLanguages).toEqual([]);
        expect(new Config({ ...stored, from: 'en' } as never).sourceLanguages).toEqual(['en']);
        expect(new Config({ ...stored, from: 'en', sourceLanguages: ['ko', 'fr'] } as never).sourceLanguages).toEqual(['ko', 'fr']);
        expect(JSON.stringify(new Config({ ...stored, from: 'ja' } as never))).not.toContain('"from"');
    });

    it('原文语言只保留选项内、非目标语言的值并去重', () => {
        // stored.to === 'ja'
        expect(new Config({ ...stored, from: 'ja' } as never).sourceLanguages).toEqual([]);
        expect(new Config({ ...stored, from: 'de' } as never).sourceLanguages).toEqual([]);
        expect(new Config({ ...stored, sourceLanguages: 'en' } as never).sourceLanguages).toEqual([]);
        expect(new Config({ ...stored, sourceLanguages: ['en', 'ja', 'de', 'en', 'fr'] }).sourceLanguages).toEqual(['en', 'fr']);
        expect(new Config({ sourceLanguages: ['en'], to: 'en' }).sourceLanguages).toEqual([]);
    });

    it('旧配置的 Chrome 引擎字段迁移为独立服务', () => {
        const chrome = { ...stored, service: services.chromeTranslator };
        expect(new Config({ ...chrome, chromeTranslationEngine: 'prompt' } as never).service).toBe(services.chromeGemma);
        expect(new Config({ ...chrome, chromeTranslationEngine: 'translator' } as never).service).toBe(services.chromeTranslator);
        expect(new Config(chrome).service).toBe(services.chromeTranslator);
        expect(JSON.stringify(new Config({ ...chrome, chromeTranslationEngine: 'prompt' } as never))).not.toContain('chromeTranslationEngine');
    });

    it.each(['read', 'json', 'shape'])("配置异常 %s 不用默认值覆盖用户设置", async mode => {
        const getItem = mode === 'read' ? vi.fn().mockRejectedValue(new Error('读失败'))
          : vi.fn().mockResolvedValue(mode === 'json' ? 'broken' : '{}');
        const setItem = vi.fn();
        vi.stubGlobal('storage', { getItem, setItem, watch: vi.fn() });
        const { configReady } = await import('../entrypoints/config/store');
        await configReady;
        expect(setItem).not.toHaveBeenCalled();
    });

    it('外发设置改变才更新版本，首次读失败后可恢复', async () => {
        const c = new Config();
        expect(patchConfig(c, { style: 7 }).routeId).toBe(c.routeId);
        expect(patchConfig(c, { token: { custom: 'test' } }).routeId).not.toBe(c.routeId);
        const getItem = vi.fn().mockRejectedValueOnce(new Error('读失败')).mockResolvedValueOnce(JSON.stringify(stored));
        vi.stubGlobal('storage', { getItem, watch: vi.fn() });
        const settings = await import('../entrypoints/config/store');
        await settings.configReady;
        expect(settings.configAvailable).toBe(true);
        expect(settings.config.to).toBe('ja');
    });

    it('两个设置页串行合并不同字段，失败写入不覆盖上次成功的值', async () => {
        const setItem = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('storage', { getItem: async () => JSON.stringify(stored), setItem, watch: vi.fn() });
        const { config, savePreferences } = await import('../entrypoints/config/store');
        await Promise.all([savePreferences({ theme: 'light' }), savePreferences({ to: 'en', token: { custom: 'other' } })]);
        expect(JSON.parse(setItem.mock.calls[1][1])).toMatchObject({
            revision: 2, theme: 'light', to: 'en', token: { deepseek: 'saved-token', custom: 'other' },
        });
        setItem.mockRejectedValueOnce(new Error('磁盘已满'));
        await expect(savePreferences({ to: 'fr' })).rejects.toThrow();
        await savePreferences({ animations: false });
        expect(config).toMatchObject({ revision: 3, to: 'en', animations: false });
        await expect(savePreferences({ service: 'unknown' })).rejects.toThrow();
        await expect(savePreferences({ token: { custom: 'stale' } }, 'old-route')).rejects.toThrow('已更新');
        expect(config.token.custom).toBe('other');
    });

    it('内容脚本的配置不含任何模型凭据、端点、提示词或站点列表', async () => {
        const { pagePreferences } = await import('../entrypoints/config/config');
        const c = new Config({ ...stored, tinyTranslatePaceApi: {
            enabled: true, url: 'http://localhost:8765', apiKey: 'pace-secret',
        }, service: services.deepseek, user_role: { deepseek: 'saved-user {{origin}}' }, autoTranslateDomains: ['private.test'] });
        const view = pagePreferences(c, true, true);
        expect(view.validation.valid).toBe(true);
        expect(view.autoTranslate).toBe(true);
        expect(JSON.stringify(view)).not.toMatch(/pace-secret|localhost|private\.test|saved-token|saved-user|saved-system|proxy\.example|translator\.example/);
        for (const name of ['tinyTranslatePaceApi', 'tinyTranslateWebGpu', 'model', 'token', 'custom', 'proxy', 'user_role', 'system_role', 'autoTranslateDomains']) {
            expect(view).not.toHaveProperty(name);
        }
    });

    it("首次启动与跨上下文更新均处理旧服务配置", async () => {
        let watch: (value: string) => void = () => {};
        vi.stubGlobal("storage", {
            getItem: vi.fn().mockResolvedValue(JSON.stringify(stored)),
            setItem: vi.fn(),
            watch: vi.fn((_key, callback) => { watch = callback; }),
        });
        const { config, configReady } = await import("../entrypoints/config/store");
        await configReady;
        expect(config.service).toBe(defaultOption.service);
        expect(config.token).toEqual({ [services.deepseek]: "saved-token" });
        watch(JSON.stringify({ ...stored, service: services.openrouter, to: "en" }));
        expect(config.service).toBe(services.openrouter);
        expect(config.to).toBe("en");
        watch(JSON.stringify({ ...stored, service: "deeplx" }));
        expect(config.service).toBe(defaultOption.service);
        expect(JSON.stringify(config)).not.toContain("removed-secret");
    });

    it("存储字段损坏为 null 或错误类型时不抛错并安全回退默认值", () => {
        const broken = {
            token: null,
            model: "bad",
            customModel: [],
            proxy: null,
            system_role: null,
            user_role: 123,
            autoTranslateDomains: null,
            to: null,
            service: null,
        } as unknown as Partial<Config>;
        const c = new Config(broken);
        expect(c.token).toEqual({});
        expect(c.model).toEqual({});
        expect(c.customModel).toEqual({});
        expect(c.proxy).toEqual({});
        expect(c.system_role[services.deepseek]).toBe(defaultOption.system_role);
        expect(c.user_role[services.deepseek]).toBe(defaultOption.user_role);
        expect(c.autoTranslateDomains).toEqual([]);
        expect(c.to).toBe(defaultOption.to);
        expect(c.service).toBe(defaultOption.service);
    });
});

it('回环白名单拒绝 URL 规范化绕过和配置导入，后端变化使旧请求失效', async () => {
    const { paceEndpoint } = await import('../entrypoints/config/loopback');
    const { exportPreferences, importPreferences } = await import('../entrypoints/config/transfer');
    const c = new Config();
    expect(c.tinyTranslatePaceApi.enabled || c.tinyTranslateWebGpu).toBe(false);
    for (const url of ['http://localhost/', 'http://127.0.0.1:8765', 'http://[::1]:1234']) {
        expect(paceEndpoint(url)?.origin).toBe(new URL(url).origin);
    }
    for (const url of ['https://localhost', 'http://localhost.test', 'http://localhost@evil.test',
        'http://user@localhost', 'http://@localhost', 'http://127.1', 'http://2130706433',
        'http://localhost:65536', 'http://localhost/../', 'http://localhost/%2e%2e/',
        'http://localhost?x', 'http://localhost#x', 'http://[::2]', 'http://10.0.0.1']) {
        expect(paceEndpoint(url)).toBeUndefined();
        expect(new Config({ tinyTranslatePaceApi: { enabled: true, url, apiKey: 'secret' } }).tinyTranslatePaceApi.enabled).toBe(false);
    }
    const next = patchConfig(c, { tinyTranslatePaceApi: { ...c.tinyTranslatePaceApi, enabled: true, apiKey: 'secret' } });
    expect(next.routeId).not.toBe(c.routeId);
    expect(exportPreferences(next)).not.toMatch(/secret|127\.0\.0\.1/);
    expect(importPreferences(JSON.stringify(next), c)).not.toHaveProperty('tinyTranslatePaceApi');
});
