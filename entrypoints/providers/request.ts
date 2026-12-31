import { customModelString, defaultOption } from '../config/option';
import type { Config } from '../config/model';
import { TranslationCancelledError } from '../translate/errors';
import type { TranslationPurpose } from '../utils/messages';
import { servicesType, urls } from './registry';

// 仅在后台创建。批次键不含令牌、接口或提示词，所有请求参数都取自同一时刻。
export function providerTask(config: Config, service: string, origin: string, owner: string, purpose: TranslationPurpose,
    signal = new AbortController().signal, timeout?: number) {
    const { routeId, to, service: selected } = config;
    const model = config.model[service] === customModelString ? config.customModel[service] : config.model[service];
    const url = servicesType.useCustomUrl.has(service) ? config.custom : config.proxy[service] || urls[service];
    const route = Object.freeze({
        service, to, url, sources: [...config.sourceLanguages], token: config.token[service] || '', model: (model || '').replace(/（.*）/g, ''),
        system: config.system_role[service] || defaultOption.system_role,
        user: config.user_role[service] || defaultOption.user_role,
    });
    const batchKey = JSON.stringify([owner, purpose, service, routeId, to]);
    return {
        origin, route, batchKey, purpose, signal, timeout,
        check() {
            signal.throwIfAborted();
            if (routeId !== config.routeId || selected !== config.service) throw new TranslationCancelledError();
        },
    };
}

export type ProviderTask = ReturnType<typeof providerTask>;
