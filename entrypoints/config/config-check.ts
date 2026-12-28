import { customModelString } from "./option";
import { providerOf, servicesType } from "@/entrypoints/providers/registry";

export interface ConfigCheckSnapshot {
    service: string;
    token: Record<string, string>;
    model: Record<string, string>;
    customModel: Record<string, string>;
    display: number;
    custom?: string;
    proxy?: Record<string, string>;
    user_role?: Record<string, string>;
}

export interface ConfigCheckResult {
    valid: boolean;
    reason?: string;
}

// 翻译前校验配置完整性（纯函数：不读 config 单例、不弹 toast，返回结构化结果 → 可单测）
export function validateConfig(c: ConfigCheckSnapshot): ConfigCheckResult {
    if (!providerOf(c.service)) {
        return { valid: false, reason: "翻译服务不可用，请前往设置页重新选择" };
    }
    if (servicesType.isUseToken(c.service) && !c.token[c.service]?.trim()) {
        return { valid: false, reason: "请先填写 API 令牌" };
    }
    if (servicesType.isUseModel(c.service)) {
        const model = c.model[c.service];
        const customModel = c.customModel[c.service];
        if (!model?.trim() || (model === customModelString && !customModel?.trim())) {
            return { valid: false, reason: "请先选择或填写模型" };
        }
    }
    if (c.display === 0 && servicesType.bilingualOnly(c.service)) {
        return { valid: false, reason: "当前服务仅支持双语对照，请切换模式或服务" };
    }
    const isCustom = servicesType.useCustomUrl.has(c.service);
    const endpoint = isCustom ? c.custom : servicesType.isAI(c.service) && servicesType.isUseProxy(c.service) && c.proxy?.[c.service];
    if ((isCustom || endpoint) && (!endpoint || !/^https?:\/\//i.test(endpoint) || !URL.canParse(endpoint))) {
        return { valid: false, reason: "请填写完整的 HTTP 或 HTTPS 地址" };
    }
    const template = c.user_role?.[c.service];
    if (servicesType.isAI(c.service) && template && !template.includes('{{origin}}')) {
        return { valid: false, reason: "请在用户模板中保留 {{origin}}" };
    }
    return { valid: true };
}
