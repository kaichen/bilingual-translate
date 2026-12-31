import { Config } from './model';

export const config = new Config();
export let configAvailable = false;
let revision = 0;

function applyConfig(value: unknown) {
    // 初次使用只在内存中补齐默认值。损坏的设置保留原样，避免覆盖令牌和偏好。
    try {
        const data = value == null ? new Config() : JSON.parse(String(value));
        if (typeof data?.on !== 'boolean' || typeof data.service !== 'string' || typeof data.to !== 'string') {
            throw new Error('设置格式有误');
        }
        Object.assign(config, new Config(data));
        configAvailable = true;
    } catch {
        configAvailable = false;
        config.routeId = crypto.randomUUID();
    }
}

async function loadConfig() {
    const initial = revision;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const value = await storage.getItem('local:config');
            if (initial === revision) applyConfig(value);
            return;
        } catch {
            if (initial !== revision) return;
        }
    }
}

storage.watch('local:config', (value: unknown) => {
    revision++;
    applyConfig(value);
});
export const configReady = loadConfig();
