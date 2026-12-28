import { CHROME_PROMPT_VERSION } from '../providers/llm/chrome-prompt';
import { chromeEngineOf, servicesType } from '../providers/registry';
import { customModelString } from "../config/option";

// 翻译缓存 key 前缀（与 cache.clean 共用，避免误删非翻译缓存）
export const CACHE_PREFIX = "btcache_";

export interface CacheKeyParams {
    service: string;
    model: Record<string, string>;
    customModel: Record<string, string>;
    to: string;
    style?: number;
    sourceLanguages?: string[];
}

// 两组不同种子的 32-bit FNV-1a 拼成短哈希 + 长度，避免把整段原文写入 localStorage key。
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

// 构建翻译缓存 key：前缀_v2_服务_模型_原文语言_目标语言_哈希（纯函数，不读 config 单例 → 可单测）
// 不再包含 style（纯视觉样式变更不应失效译文缓存）。
// 原文语言排序后逗号连接、空列表为 auto：缩小原文语言列表后，被排除语言的旧译文不会再从缓存返回。
export function buildKey(message: string, c: CacheKeyParams): string {
    const sources = [...new Set(c.sourceLanguages ?? [])].sort().join(',') || 'auto';
    if (servicesType.isNativeAI(c.service)) {
        const engine = chromeEngineOf(c.service);
        return [CACHE_PREFIX, 'v2', c.service, engine === 'prompt' ? CHROME_PROMPT_VERSION : engine, sources, c.to, hashText(message)].join('_');
    }
    const selectedModel = c.model[c.service] === customModelString ? c.customModel[c.service] : c.model[c.service];
    return [CACHE_PREFIX, 'v2', c.service, selectedModel ?? '', sources, c.to, hashText(message)].join('_');
}
