import { describe, expect, it } from "vitest";
import { PROVIDERS, localModelSettings, servicesType, subtitleServiceOf, urls, models, type Need } from "@/entrypoints/providers/registry";
import { options, services } from "../entrypoints/config/option";

// 锁定保留服务及其配置能力。
const GOLDEN = {
    machine: [services.microsoft, services.google, services.chromeTranslator, services.tinytranslate, services.chromeGemma],
    AI: [services.custom, services.deepseek, services.openrouter],
    useToken: [services.custom, services.deepseek, services.openrouter],
    useModel: [services.custom, services.deepseek, services.openrouter],
    useProxy: [services.deepseek, services.openrouter],
    useCustomUrl: [services.custom],
};

const GOLDEN_URL_KEYS = [services.custom, services.deepseek, services.openrouter];
const GOLDEN_MODEL_KEYS = [services.custom, services.deepseek, services.openrouter];
const NEED_VOCAB: Need[] = ["token", "model", "proxy", "customUrl", "nativeAI", "localModel"];

describe("providers — 派生 servicesType 与黄金快照一致", () => {
    for (const [key, expected] of Object.entries(GOLDEN)) {
        it(`servicesType.${key}`, () => {
            expect(servicesType[key as keyof typeof GOLDEN]).toEqual(new Set(expected));
        });
    }
});

describe("providers — 派生 urls / models 键集一致", () => {
    it("urls 仅包含保留服务", () => {
        expect(new Set(Object.keys(urls))).toEqual(new Set(GOLDEN_URL_KEYS));
    });
    it("models 仅包含保留服务", () => {
        expect(new Set(models.keys())).toEqual(new Set(GOLDEN_MODEL_KEYS));
    });
});

describe("providers — 单一真相源不变量", () => {
    it("服务常量只包含八个保留服务", () => {
        expect(Object.values(services).sort()).toEqual([
            "microsoft", "google", "chromeTranslator", "tinytranslate", "chromeGemma", "custom", "deepseek", "openrouter",
        ].sort());
        expect(new Set(Object.values(services))).toEqual(new Set(PROVIDERS.map((p) => p.name)));
    });

    it("每个 needs 词都在词表内", () => {
        for (const p of PROVIDERS) {
            for (const n of p.needs) expect(NEED_VOCAB).toContain(n);
        }
    });

    it("provider name 无重复", () => {
        const names = PROVIDERS.map((p) => p.name);
        expect(names.length).toBe(new Set(names).size);
    });

    it("下拉 options.services 的 value 集 == PROVIDERS.name 集", () => {
        const dropdown = options.services.filter((o) => !(o as any).disabled).map((o) => o.value);
        expect(new Set(dropdown)).toEqual(new Set(PROVIDERS.map((p) => p.name)));
    });
});

describe("providers — 视频字幕只用机器翻译", () => {
    it("机器翻译服务原样使用，大模型与 Chrome Gemma 改用微软", () => {
        for (const s of [services.microsoft, services.google, services.chromeTranslator, services.tinytranslate]) expect(subtitleServiceOf(s)).toBe(s);
        for (const s of [services.chromeGemma, services.deepseek, services.openrouter, services.custom]) expect(subtitleServiceOf(s)).toBe(services.microsoft);
    });
});

describe("providers — 本地模型能力派生", () => {
    it("servicesType.batchSize 锁定 tinytranslate 微批上限为 4", () => {
        expect(servicesType.batchSize(services.tinytranslate)).toBe(4);
    });

    it("isLocalModel 与 isOnDevice 精确区分本地下载模型与原生 AI", () => {
        expect(servicesType.isLocalModel(services.tinytranslate)).toBe(true);
        expect(servicesType.isNativeAI(services.tinytranslate)).toBe(false);
        expect(servicesType.isOnDevice(services.tinytranslate)).toBe(true);

        for (const s of [services.chromeTranslator, services.chromeGemma]) {
            expect(servicesType.isLocalModel(s)).toBe(false);
            expect(servicesType.isNativeAI(s)).toBe(true);
            expect(servicesType.isOnDevice(s)).toBe(true);
        }

        for (const s of [services.microsoft, services.google, services.deepseek, services.openrouter, services.custom]) {
            expect(servicesType.isLocalModel(s)).toBe(false);
            expect(servicesType.isOnDevice(s)).toBe(false);
        }
    });

    it("localModelSettings 返回浅拷贝后的语言设置", () => {
        const sourceLanguages = ["en", "ja"];
        const settings = localModelSettings({ sourceLanguages, to: "zh-Hans" });
        expect(settings).toEqual({ sources: ["en", "ja"], to: "zh-Hans" });
        sourceLanguages.push("fr");
        expect(settings.sources).toEqual(["en", "ja"]);
    });

    it("tinytranslate 位于「机器翻译」分组下", () => {
        const machineIdx = options.services.findIndex((o) => o.value === "machine");
        const aiIdx = options.services.findIndex((o) => o.value === "ai");
        const ttIdx = options.services.findIndex((o) => o.value === services.tinytranslate);
        expect(ttIdx).toBeGreaterThan(machineIdx);
        expect(ttIdx).toBeLessThan(aiIdx);
    });
});
