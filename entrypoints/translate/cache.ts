import { config } from "@/entrypoints/config/config";
import { buildKey, CACHE_PREFIX } from "./cache-key";

const MEMORY_CACHE_MAX = 2000;
const memoryCache = new Map<string, string>();
let storageFailed = false;

function memorySet(key: string, value: string) {
    if (memoryCache.has(key)) memoryCache.delete(key);
    memoryCache.set(key, value);
    if (memoryCache.size > MEMORY_CACHE_MAX) {
        const oldest = memoryCache.keys().next().value;
        if (oldest !== undefined) memoryCache.delete(oldest);
    }
}

function cleanStorageOnly() {
    try {
        const keysToDelete: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(CACHE_PREFIX)) keysToDelete.push(key);
        }
        keysToDelete.forEach(key => localStorage.removeItem(key));
    } catch {
        storageFailed = true;
    }
}

// key 拼接逻辑（纯）在 cache-key.ts；这里把 config 单例的相关字段喂进去。
// service 缺省为当前配置的服务；指定服务翻译（如视频字幕）时按实际使用的服务生成键。
export const keyOf = (message: string, service = config.service) => service === config.service ? buildKey(message, config) : buildKey(message, {
    service, model: config.model, customModel: config.customModel, to: config.to, sourceLanguages: config.sourceLanguages,
});

export const cache = {
    // 存入缓存并设置过期时间
    set(set: Set<any>, key: any, expire: number) {
        // 如果禁用缓存，则不执行任何操作
        if (!config.useCache) return;
        
        set.add(key);
        if (expire >= 0) {
            setTimeout(() => set.delete(key), expire);
        }
    },

    // local 系列为特化的缓存方法，用于操作翻译缓存（L1 内存 + L2 localStorage，异常绝不外抛）
    localSet(key: string, value: string, service?: string) {
        // 如果禁用缓存，则不执行任何操作
        if (!config.useCache) return;
        
        const storageKey = keyOf(key, service);
        memorySet(storageKey, value);
        try {
            localStorage.setItem(storageKey, value);
            storageFailed = false;
        } catch {
            // 配额满时清理旧翻译缓存后重试一次，仍失败则退化为仅内存缓存
            cleanStorageOnly();
            try {
                localStorage.setItem(storageKey, value);
                storageFailed = false;
            } catch {
                storageFailed = true;
            }
        }
    },

    localSetDual(key: string, value: string) {
        // 如果禁用缓存，则不执行任何操作
        if (!config.useCache) return;
        
        this.localSet(value, key);
        this.localSet(key, value);
    },

    localGet(origin: string, service?: string) {
        // 如果禁用缓存，则始终返回 null
        if (!config.useCache) return null;
        
        const storageKey = keyOf(origin, service);
        // 外部（如 DevTools 或测试 beforeEach）清空了 localStorage 时同步丢弃 L1，避免脏读
        if (!storageFailed && memoryCache.size > 0) {
            try {
                if (localStorage.length === 0) memoryCache.clear();
            } catch {
                storageFailed = true;
            }
        }
        const cached = memoryCache.get(storageKey);
        if (cached !== undefined) return cached;

        try {
            const stored = localStorage.getItem(storageKey);
            if (stored !== null) memorySet(storageKey, stored);
            return stored;
        } catch {
            storageFailed = true;
            return null;
        }
    },

    localRemove(origin: string) {
        const key = keyOf(origin);
        let result = memoryCache.get(key) ?? null;
        memoryCache.delete(key);
        try {
            if (result === null) result = localStorage.getItem(key);
            localStorage.removeItem(key);
        } catch {
            storageFailed = true;
        }
        if (result) {
            const reverseKey = keyOf(result);
            memoryCache.delete(reverseKey);
            try {
                localStorage.removeItem(reverseKey);
            } catch {
                storageFailed = true;
            }
        }
    },

    // 24h 清理一次缓存（每次页面打开即 main.js 时都应该调用）
    cleaner() {
        try {
            const lastSessionTimestamp = localStorage.getItem('flLastSessionTimestamp');
            const currentTime = Date.now();

            if (!lastSessionTimestamp || currentTime - parseInt(lastSessionTimestamp) > 24 * 3600000) {
                this.clean();
                localStorage.setItem('flLastSessionTimestamp', currentTime.toString());
            }
        } catch {
            storageFailed = true;
        }
    },

    // 清除当前 url.host 的翻译缓存
    clean() {
        memoryCache.clear();
        storageFailed = false;
        cleanStorageOnly();
    }
};

// 用于节点序列化
export function stringifyNode(node: any): string {
    const serializer = new XMLSerializer();
    let outerHTML = serializer.serializeToString(node);
    // 移除多余的空白符
    return outerHTML.replace(/\s{2,}/g, ' ').trim();
}
