import { describe, expect, it } from "vitest";
import { buildKey, CACHE_PREFIX, TINYTRANSLATE_CACHE_VERSION, type CacheKeyParams } from "../entrypoints/translate/cache-key";
import { customModelString, services } from "../entrypoints/config/option";
import { CHROME_PROMPT_VERSION } from "../entrypoints/providers/llm/chrome-prompt";

const base: CacheKeyParams = {
  service: services.deepseek,
  model: { [services.deepseek]: "deepseek-chat" },
  customModel: { [services.deepseek]: "my-model" },
  to: "zh-Hans",
  style: 1,
};

describe("buildKey — 纯缓存 key 拼接", () => {
  it('接口、模板和自定义模型改变时失效，持久键不包含接口参数或原文', () => {
    const c = { ...base, service: services.custom, model: { custom: customModelString },
      customModel: { custom: 'local-model' }, custom: 'https://test.invalid/v1?private=42' };
    const key = buildKey('sensitive content', c);
    expect(key).not.toMatch(/sensitive|private|local-model/);
    for (const patch of [
      { custom: 'https://other.invalid' }, { customModel: { custom: 'another' } },
      { user_role: { custom: 'A {{origin}}' } }, { system_role: { custom: 'B' } },
    ]) expect(buildKey('sensitive content', { ...c, ...patch })).not.toEqual(key);
    expect(buildKey('hi', base)).not.toBe(buildKey('hi', { ...base, proxy: { deepseek: 'https://other.invalid' } }));
  });

  it("纯视觉样式 style 变更不影响缓存 key；目标语言或服务不同 → key 不同", () => {
    expect(buildKey("x", base)).toBe(buildKey("x", { ...base, style: 0 }));
    expect(buildKey("x", base)).toBe(buildKey("x", { ...base, style: undefined }));
    expect(buildKey("x", base)).not.toBe(buildKey("x", { ...base, to: "en" }));
    expect(buildKey("x", base)).not.toBe(buildKey("x", { ...base, service: services.openrouter }));
  });

  it("长文本生成短哈希 key，且不同文本 key 不同", () => {
    const longA = "a".repeat(2000);
    const longB = "a".repeat(1999) + "b";
    const keyA = buildKey(longA, base);
    const keyB = buildKey(longB, base);
    expect(keyA.length).toBeLessThan(80);
    expect(keyA).not.toBe(keyB);
  });

  it.each([services.deepseek, services.chromeTranslator, services.chromeGemma, services.tinytranslate])("%s：原文语言列表不同 → key 不同，顺序无关", (service) => {
    const key = (sourceLanguages?: string[]) => buildKey("x", { ...base, service, sourceLanguages });
    const keys = new Set([key(), key(["en", "ja"]), key(["fr", "ko"]), key(["en"])]);
    expect(keys.size).toBe(4);
    expect(key([])).toBe(key());
    expect(key(["ja", "en"])).toBe(key(["en", "ja"]));
  });

  it("新版本使用独立的缓存键空间", () => {
    expect(buildKey("hi", base).startsWith(CACHE_PREFIX)).toBe(true);
  });
});


describe('Chrome 引擎缓存隔离', () => {
  const native = { ...base, service: services.chromeTranslator, sourceLanguages: [] as string[] };
  it('原生翻译、大模型和旧缓存互不串用', () => {
    const translator = buildKey('hello', native);
    const prompt = buildKey('hello', { ...native, service: services.chromeGemma });
    expect(translator).not.toBe(prompt);
    expect(prompt).toContain(CHROME_PROMPT_VERSION);
    expect(translator).not.toBe(`${CACHE_PREFIX}_1_chromeTranslator__zh-Hans_hello`);
    expect(buildKey('hello', { ...native, sourceLanguages: ['ja'] })).not.toBe(translator);
  });
});

describe('TinyTranslate 模型缓存隔离', () => {
  const local = { ...base, service: services.tinytranslate, sourceLanguages: ['en'] };
  it('注入 ttpack03-v1 版本标识且与其他服务隔离', () => {
    expect(TINYTRANSLATE_CACHE_VERSION).toBe('ttpack03-v1');
    const key = buildKey('hello', local);
    expect(key).toContain(TINYTRANSLATE_CACHE_VERSION);
    expect(buildKey('hello', { ...local, beam: 1 })).not.toBe(buildKey('hello', { ...local, beam: 2 }));
    expect(key).not.toBe(buildKey('hello', { ...local, service: services.chromeTranslator }));
    expect(key).not.toBe(buildKey('hello', { ...local, service: services.microsoft }));
    expect(key).not.toBe(buildKey('hello', { ...local, to: 'en' }));
    expect(key).not.toBe(buildKey('hello', { ...local, sourceLanguages: ['ja'] }));
  });
});
