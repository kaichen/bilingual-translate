import { validPaceApi } from './loopback';
import { defaultOption, options, services } from "./option";
import { providerOf } from "@/entrypoints/providers/registry";

interface IMapping {
    [key: string]: string;
}

export class Config {
    tinyTranslatePaceApi = { ...defaultOption.tinyTranslatePaceApi };
    tinyTranslateWebGpu: boolean = defaultOption.tinyTranslateWebGpu;
    // 只在影响翻译路由的字段变动时更新。消息传版本，不传凭据。
    routeId = 'initial';
    revision = 0;
    on: boolean; // 是否开启
    autoTranslate: boolean; // 是否即时翻译（全局）
    autoTranslateDomains: string[]; // 始终自动翻译的站点 key 列表（getDomainKey）
    youtubeSubtitle: boolean; // 是否启用视频字幕翻译
    youtubeDubbing: boolean; // 是否启用字幕配音（TTS 朗读字幕并静音原声）
    youtubeDubbingSource: string; // 配音朗读内容：translation=译文，origin=原文
    sourceLanguages: string[]; // 只翻译这些原文语言；空数组表示自动检测、全部翻译
    to: string;
    hotkey: string;
    style: number;
    display: number = 1;
    service: string;
    token: IMapping;
    model: IMapping;
    customModel: IMapping;  // 自定义模型名称
    proxy: IMapping;  // 代理地址
    custom: string; // 本地服务地址
    system_role: IMapping;
    user_role: IMapping;
    count: number;  // 翻译次数
    theme: string;  // 主题模式：'auto' | 'light' | 'dark'
    useCache: boolean; // 是否使用缓存
    customHotkey: string; // 自定义鼠标悬浮快捷键
    maxConcurrentTranslations: number; // 最大并发翻译数量
    animations: boolean; // 是否启用动画效果
    inputBoxTranslationTrigger: string; // 输入框翻译触发方式
    inputBoxTranslationTarget: string; // 输入框翻译目标语言

    constructor(values: Partial<Config> = {}) {
        this.on = true;
        this.autoTranslate = false;
        this.autoTranslateDomains = [];
        this.youtubeSubtitle = false;
        this.youtubeDubbing = false;
        this.youtubeDubbingSource = 'translation';
        this.sourceLanguages = [];
        this.to = defaultOption.to;
        this.style = defaultOption.style;
        this.display = defaultOption.display;
        this.hotkey = defaultOption.hotkey;
        this.service = defaultOption.service;
        this.token = {};
        this.model = {};
        this.customModel = {};
        this.proxy = {};
        this.custom = defaultOption.custom;
        this.system_role = systemRoleFactory();
        this.user_role = userRoleFactory();
        this.count = 0;
        this.theme = 'auto';  // 默认跟随系统
        this.useCache = true; // 默认开启缓存
        this.customHotkey = ''; // 自定义鼠标悬浮快捷键为空
        this.maxConcurrentTranslations = 6; // 默认最大并发数为6
        this.animations = true; // 默认启用动画
        this.inputBoxTranslationTrigger = 'disabled'; // 默认关闭输入框翻译
        this.inputBoxTranslationTarget = 'en'; // 默认翻译成英文

        // 只载入现有配置字段，忽略已移除服务的专属设置以及 null/undefined 损坏值。
        for (const key of Object.keys(this) as (keyof Config)[]) {
            const incoming = values[key];
            if (incoming !== undefined && incoming !== null) Object.assign(this, {[key]: incoming});
        }
        for (const key of ['token', 'model', 'customModel', 'proxy', 'system_role', 'user_role'] as const) {
            const map = this[key];
            if (typeof map !== 'object' || map === null || Array.isArray(map)) {
                this[key] = key === 'system_role' ? systemRoleFactory() : key === 'user_role' ? userRoleFactory() : {};
                continue;
            }
            this[key] = Object.fromEntries(Object.entries(map).filter(([service, value]) => providerOf(service) && typeof value === 'string'));
        }
        if (!validPaceApi(this.tinyTranslatePaceApi)) this.tinyTranslatePaceApi = { ...defaultOption.tinyTranslatePaceApi };
        this.tinyTranslateWebGpu = this.tinyTranslateWebGpu === true;
        if (!Number.isSafeInteger(this.revision) || this.revision < 0) this.revision = 0;
        if (typeof this.routeId !== 'string' || !this.routeId) this.routeId = 'initial';
        this.autoTranslateDomains = Array.isArray(this.autoTranslateDomains)
            ? [...new Set(this.autoTranslateDomains.filter((d): d is string => typeof d === 'string' && d.trim().length > 0))]
            : [];
        // 旧配置的单个源语言迁移为原文语言列表。
        const legacyFrom = (values as { from?: string }).from;
        if (!('sourceLanguages' in values) && legacyFrom && legacyFrom !== 'auto') this.sourceLanguages = [legacyFrom];
        // 只保留选项里有、且不是目标语言的原文语言：界面隐藏了目标语言的勾选框，留着它用户清不掉，会什么都不翻译。
        const validSources = new Set(options.to.map(option => option.value).filter(language => language !== this.to));
        this.sourceLanguages = Array.isArray(this.sourceLanguages)
            ? [...new Set(this.sourceLanguages)].filter(language => validSources.has(language)) : [];
        // 旧配置用引擎字段区分两种 Chrome 本地翻译，现在各是一个服务。
        if (this.service === services.chromeTranslator && (values as { chromeTranslationEngine?: string }).chromeTranslationEngine === 'prompt') {
            this.service = services.chromeGemma;
        }
        if (!providerOf(this.service)) this.service = defaultOption.service;
        if (this.hotkey === 'TripleClickScree') this.hotkey = 'TripleClickScreen';
    }
}

// 构建所有服务的 system_role
function systemRoleFactory(): IMapping {
    let systems_role: IMapping = {};
    Object.keys(services).forEach(key => systems_role[key] = defaultOption.system_role);
    return systems_role;
}

// 构建所有服务的 user_role
function userRoleFactory(): IMapping {
    let users_role: IMapping = {};
    Object.keys(services).forEach(key => users_role[key] = defaultOption.user_role);
    return users_role;
}

export function patchConfig(current: Config, patch: Partial<Config>): Config {
    const merged = { ...current, ...patch };
    for (const key of ['token', 'model', 'customModel', 'proxy', 'system_role', 'user_role'] as const) {
        if (patch[key]) merged[key] = { ...current[key], ...patch[key] };
    }
    const next = new Config(merged);
    next.revision = current.revision + 1;
    const routeFields: (keyof Config)[] = [
        'tinyTranslatePaceApi', 'tinyTranslateWebGpu', 'service', 'token', 'model', 'customModel', 'to', 'sourceLanguages', 'proxy', 'custom', 'system_role', 'user_role',
    ];
    if (routeFields.some(key => JSON.stringify(next[key]) !== JSON.stringify(current[key]))) {
        next.routeId = crypto.randomUUID();
    } else {
        next.routeId = current.routeId;
    }
    return next;
}
