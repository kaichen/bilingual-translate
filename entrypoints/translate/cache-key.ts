import { CHROME_PROMPT_VERSION } from '../providers/llm/chrome-prompt';
import { chromeEngineOf, servicesType, urls } from '../providers/registry';
import { customModelString, defaultOption } from "../config/option";

// 协议变化时切换版本，旧 HTML 译文不可用于纯文本和占位符渲染。
export const CACHE_PREFIX = "btcache_";
export const TINYTRANSLATE_CACHE_VERSION = 'ttpack03-v1';

export interface CacheKeyParams {
    service: string;
    beam?: number;
    tinyTranslateWebGpu?: boolean;
    tinyTranslatePaceApi?: { enabled: boolean; url: string };
    model: Record<string, string>;
    customModel: Record<string, string>;
    to: string;
    style?: number;
    custom?: string;
    proxy?: Record<string, string>;
    system_role?: Record<string, string>;
    user_role?: Record<string, string>;
    sourceLanguages?: string[];
}

// 两组不同种子的 32-bit FNV-1a 拼成短哈希 + 长度，避免把原文写入持久键。
export function hashText(text: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 0x01000193);
        h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${text.length.toString(36)}`;
}

// 样式与令牌不写入键。接口可能带私有参数，连同模型和提示词一起只存摘要。
export function buildKey(message: string, c: CacheKeyParams): string {
    const service = c.service;
    const sources = [...new Set(c.sourceLanguages ?? [])].sort();
    const engine = servicesType.isNativeAI(service) ? chromeEngineOf(service) : '';
    const version = engine === 'prompt'
        ? CHROME_PROMPT_VERSION
        : servicesType.isLocalModel(service)
            ? `${TINYTRANSLATE_CACHE_VERSION}-b${c.beam ?? 2}`
            : engine;
    const model = c.model[service] === customModelString ? c.customModel[service] : c.model[service];
    const endpoint = servicesType.useCustomUrl.has(service) ? c.custom : c.proxy?.[service] || urls[service];
    const settings = servicesType.isAI(service) ? [
        model, endpoint, c.system_role?.[service] || defaultOption.system_role, c.user_role?.[service] || defaultOption.user_role,
    ] : servicesType.isLocalModel(service) ? [
        c.tinyTranslateWebGpu === true, c.tinyTranslatePaceApi?.enabled ? c.tinyTranslatePaceApi.url : '',
    ] : [];
    return [CACHE_PREFIX, 'v4', service, version, hashText(JSON.stringify([sources, c.to, settings, message]))].join('_');
}
