import { customModelString, defaultOption } from '../config/option';
import type { Config } from '../config/model';
import { TranslationCancelledError } from '../translate/errors';
import type { TranslationPurpose, RequestBatchOrder, RequestPriority } from '../utils/messages';
import { servicesType, urls } from './registry';

// 仅在后台创建。批次键不含令牌、接口或提示词，所有请求参数都取自同一时刻。
export function providerTask(config: Config, service: string, origin: string, owner: string, purpose: TranslationPurpose,
    signal = new AbortController().signal, timeout?: number, priority: RequestPriority = 'visible', batchOrder?: RequestBatchOrder) {
    const { routeId, service: selected } = config;
    const to = purpose === 'input' ? config.inputBoxTranslationTarget : config.to;
    const model = config.model[service] === customModelString ? config.customModel[service] : config.model[service];
    const url = servicesType.useCustomUrl.has(service) ? config.custom : config.proxy[service] || urls[service];
    const route = Object.freeze({
        service, to, url, sources: [...config.sourceLanguages], token: config.token[service] || '', model: (model || '').replace(/（.*）/g, ''),
        system: config.system_role[service] || defaultOption.system_role,
        user: config.user_role[service] || defaultOption.user_role,
    });
    const batchKey = JSON.stringify([owner, purpose, service, routeId, to]);
    return {
        acceleration: servicesType.isLocalModel(service) ? {
            pace: config.tinyTranslatePaceApi.enabled ? { ...config.tinyTranslatePaceApi } : undefined,
            webGpu: config.tinyTranslateWebGpu,
        } : undefined,
        origin, route, batchKey, purpose, signal, timeout, priority, batchOrder,
        limit: () => Math.max(1, Math.min(100, Math.floor(config.maxConcurrentTranslations) || 6)),
        check() {
            if (routeId !== config.routeId || selected !== config.service ||
                (purpose === 'subtitle' && !config.youtubeSubtitle) ||
                (purpose === 'input' && (config.inputBoxTranslationTrigger === 'disabled' || config.inputBoxTranslationTarget !== to))) {
                throw new TranslationCancelledError();
            }
        },
    };
}

export type ProviderTask = ReturnType<typeof providerTask>;
