import { checkedFetch } from '../network';
import { services } from '../../config/option';
import { batchProvider } from '../batch';
import type { ProviderTask } from '../request';
import { commonMsgTemplate } from './template';
import { BATCH_SYSTEM_INSTRUCTION, formatBatchSegments, hasSegmentMarker, parseBatchSegments } from './batch-protocol';

export const CHAT_BATCH_MAX_ITEMS = 10;
export const CHAT_BATCH_MAX_CHARS = 2400;

interface ChatHooks {
    headers?: Record<string, string>;
    temperature?: (model: string) => number | undefined;
}

function chat(hooks: ChatHooks = {}) {
    return batchProvider({
        size: CHAT_BATCH_MAX_ITEMS, chars: CHAT_BATCH_MAX_CHARS, delay: 30, single: hasSegmentMarker,
        async send({ route, signal }, collect) {
            const texts = collect();
            const multiple = texts.length > 1;
            const origin = multiple ? formatBatchSegments(texts) : texts[0];
            const extraSystem = multiple ? BATCH_SYSTEM_INSTRUCTION : '';
            const temperature = hooks.temperature ? hooks.temperature(route.model) : 1;
            const resp = await checkedFetch(route.url, {
                signal,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + route.token,
                    ...hooks.headers,
                },
                body: commonMsgTemplate(route, origin, extraSystem, temperature),
            });
            const content = (await resp.json()).choices[0].message.content;
            const text = content.replace(/^<think>[\s\S]*?<\/think>/, '');
            return multiple ? parseBatchSegments(text, texts) ?? undefined : [text];
        },
    });
}

export const chatServices: Record<string, (task: ProviderTask) => Promise<string>> = {
    [services.openrouter]: chat({ headers: { 'X-Title': 'bilingual translate' } }),
    [services.deepseek]: chat({ temperature: model => model === 'deepseek-reasoner' ? undefined : 0.7 }),
    [services.custom]: chat(),
};
