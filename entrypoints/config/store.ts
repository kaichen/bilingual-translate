import { validPaceApi } from './loopback';
import { Config, patchConfig } from './model';
import { providerOf, servicesType } from '../providers/registry';
import { options } from './option';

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
        const next = new Config(data);
        if (value != null && configAvailable && next.revision < config.revision) return;
        Object.assign(config, next);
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
const access = globalThis.chrome?.storage?.local?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
export const configReady = Promise.resolve(access).then(loadConfig, () => {
    configAvailable = false;
});

// 仅接受受信任的设置页、弹窗发来的字段补丁。未填完的连接可以保存，但校验通过后才能使用。
function validatePatch(patch: Partial<Config>) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('无效的设置');
    for (const [key, value] of Object.entries(patch)) {
        const field = key as keyof Config;
        if (!Object.hasOwn(config, field) || ['routeId', 'revision', 'count'].includes(field)
            || value == null || typeof value !== typeof config[field]) throw new Error('无效的设置字段');
        if (field === 'tinyTranslatePaceApi') {
            if (!validPaceApi(value)) throw new Error('请使用有效的 HTTP 回环地址');
        } else if (Array.isArray(config[field])) {
            if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw new Error('无效的选项列表');
        } else if (typeof value === 'object') {
            if (Array.isArray(value) || Object.entries(value).some(([k, v]) => !providerOf(k) || typeof v !== 'string')) {
                throw new Error('无效的服务设置');
            }
        }
    }
    const limit = patch.maxConcurrentTranslations;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) throw new Error('并发数无效');
    if (patch.service !== undefined && !providerOf(patch.service)) throw new Error('未知的翻译服务');
    if (patch.to !== undefined && !options.to.some(x => x.value === patch.to)) throw new Error('目标语言无效');
}

let writing = Promise.resolve();
export function savePreferences(patch: Partial<Config>, expectedRoute?: string): Promise<Config> {
    const result = writing.then(async () => {
        await configReady;
        if (!configAvailable) throw new Error('无法读取原设置，已保留原始数据');
        if (expectedRoute !== undefined && expectedRoute !== config.routeId) throw new Error('连接设置已更新，请重新检查');
        validatePatch(patch);
        const next = patchConfig(config, patch);
        if (next.display === 0 && servicesType.bilingualOnly(next.service)) throw new Error('此服务仅支持双语对照');
        await storage.setItem('local:config', JSON.stringify(next));
        Object.assign(config, next);
        return next;
    });
    writing = result.then(() => {}, () => {});
    return result;
}
