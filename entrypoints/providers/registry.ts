import { workerCount } from './tinytranslate/policy';
import { customModelString, services } from "../config/option";
import type { Config } from "../config/model";
import type { ChromeTranslationEngine } from "./chrome-ai-types";

// Provider 注册表：每个翻译服务一条记录的单一真相源。
// servicesType / urls / models 全部由 PROVIDERS 派生，不再手工并列维护。
// 详见 CONTEXT.md。本模块是纯数据，不 import 任何 service 实现，故可在 vitest 下直接测试。

export type ProviderKind = "machine" | "ai";

// 能力词表：一个 Provider 需要哪些配置字段。取代散落的 servicesType Set 与硬编码服务名谓词。
export type Need =
    | "token"
    | "model"
    | "proxy"
    | "customUrl"
    | "nativeAI"
    | "localModel";

export interface Provider {
    name: string;
    kind: ProviderKind;
    url?: string;        // 仅静态翻译 endpoint；动态拼接 / 无 fetch 的服务留空
    models?: string[];
    needs: Need[];
    bilingualOnly?: boolean;
    workers?: () => number;
    batchSize?: number;  // 单次请求可合并的段数上限；声明后队列会放行对应并发以便微批处理
}

export const PROVIDERS: Provider[] = [
    // 传统机器翻译
    {name: services.microsoft, kind: "machine", needs: [], batchSize: 30},
    {name: services.google, kind: "machine", needs: [], bilingualOnly: true, batchSize: 15},
    {name: services.chromeTranslator, kind: "machine", needs: ["nativeAI"]},
    {name: services.tinytranslate, kind: "machine", needs: ["localModel"], batchSize: 4, workers: workerCount},
    // 提示词固定、无令牌和模型配置，按机器翻译归类
    {name: services.chromeGemma, kind: "machine", needs: ["nativeAI"]},

    // 大模型翻译
    {name: services.custom, kind: "ai", url: "https://localhost:11434/v1/chat/completions", models: ["gpt-5-nano", "gpt-5-mini", "gpt5", "gpt-4o", "gemma:7b", "llama2:7b", "mistral:7b", customModelString], needs: ["token", "model", "customUrl"], batchSize: 10},
    {name: services.deepseek, kind: "ai", url: "https://api.deepseek.com/chat/completions", models: ["deepseek-chat", "deepseek-reasoner", customModelString], needs: ["token", "model", "proxy"], batchSize: 10},
    {name: services.openrouter, kind: "ai", url: "https://openrouter.ai/api/v1/chat/completions", models: ["meta-llama/llama-3.1-8b-instruct", "google/gemini-2.0-flash-exp", "qwen/qwen-2-7b-instruct", "huggingfaceh4/zephyr-7b-beta", customModelString], needs: ["token", "model", "proxy"], batchSize: 10},
];

const byName = new Map<string, Provider>(PROVIDERS.map((p) => [p.name, p]));

export const providerOf = (name: string): Provider | undefined => byName.get(name);

// 两个 Chrome 本地服务共用一套实现，引擎由服务名决定。
export const chromeEngineOf = (service: string): ChromeTranslationEngine =>
    service === services.chromeGemma ? "prompt" : "translator";

export const nativeSettings = (c: Pick<Config, 'service' | 'sourceLanguages' | 'to'>) => ({
    engine: chromeEngineOf(c.service), sources: [...c.sourceLanguages], to: c.to,
});

export const localModelSettings = (c: Pick<Config, 'sourceLanguages' | 'to'>) => ({
    sources: [...c.sourceLanguages], to: c.to,
});

// 派生视图：以下全部从 PROVIDERS 计算得出 ----------------------------------

const setOf = (pred: (p: Provider) => boolean): Set<string> =>
    new Set(PROVIDERS.filter(pred).map((p) => p.name));

const needs = (n: Need) => (p: Provider) => p.needs.includes(n);

export const servicesType = {
    bilingualOnly: (service: string) => !!providerOf(service)?.bilingualOnly,
    batchSize: (service: string) => providerOf(service)?.batchSize,
    machine: setOf((p) => p.kind === "machine"),
    AI: setOf((p) => p.kind === "ai"),
    useToken: setOf(needs("token")),
    useModel: setOf(needs("model")),
    useProxy: setOf(needs("proxy")),
    useCustomUrl: setOf(needs("customUrl")),

    isNativeAI: (service: string) => !!providerOf(service)?.needs.includes("nativeAI"),
    isLocalModel: (service: string) => !!providerOf(service)?.needs.includes("localModel"),
    isOnDevice: (service: string) => servicesType.isNativeAI(service) || servicesType.isLocalModel(service),
    isMachine: (service: string) => servicesType.machine.has(service),
    isAI: (service: string) => servicesType.AI.has(service),
    isUseToken: (service: string) => servicesType.useToken.has(service),
    isUseProxy: (service: string) => servicesType.useProxy.has(service),
    isUseModel: (service: string) => servicesType.useModel.has(service),
};

// 视频字幕只用机器翻译：当前服务是真正的机器翻译（微软、谷歌、Chrome 本地翻译）就用它，
// 否则（大模型服务，以及实为本地大模型的 Chrome Gemma）改用不需要令牌的微软翻译。
export const subtitleServiceOf = (service: string): string =>
    servicesType.isMachine(service) && !(servicesType.isNativeAI(service) && chromeEngineOf(service) === "prompt")
        ? service : services.microsoft;

export const urls: Record<string, string> = Object.fromEntries(
    PROVIDERS.filter((p) => p.url).map((p) => [p.name, p.url!]),
);

export const models = new Map<string, string[]>(
    PROVIDERS.filter((p) => p.models).map((p) => [p.name, p.models!]),
);
