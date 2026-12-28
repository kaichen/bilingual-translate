// AI chat-completion adapter：统一 fetch / 错误处理 / contentPostHandler / 微批处理。
// per-provider 变化点收敛为两段生命周期钩子 onRequest / onResponse，全缺省即 OpenAI 兼容。
// 详见 CONTEXT.md。
import { method } from "../../utils/constant";
import { urls } from "@/entrypoints/providers/registry";
import { services } from "../../config/option";
import { config } from "@/entrypoints/config/config";
import { commonMsgTemplate, deepseekMsgTemplate } from "./template";
import {
    BATCH_SYSTEM_INSTRUCTION,
    formatBatchSegments,
    hasSegmentMarker,
    parseBatchSegments,
} from "./batch-protocol";

export const CHAT_BATCH_MAX_ITEMS = 10;
export const CHAT_BATCH_MAX_CHARS = 2400;
const CHAT_BATCH_WINDOW_MS = 30;

export interface RequestParts {
    url: string;
    headers: HeadersInit;
    body: string;
}

export interface ChatHooks {
    onRequest?: (message: any) => RequestParts | Promise<RequestParts>;
    onResponse?: (json: any) => string;
}

const proxyOr = (fallback: string) => config.proxy[config.service] || fallback;

const bearerHeaders = (token: string): HeadersInit => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
});

// OpenAI 兼容缺省：Bearer token + proxy‖urls[name] + commonMsgTemplate
export const openaiRequest = (message: any): RequestParts => ({
    url: proxyOr(urls[config.service]),
    headers: bearerHeaders(config.token[config.service]),
    body: commonMsgTemplate(message.origin, message._extraSystem),
});
export const openaiResponse = (json: any): string => json.choices[0].message.content;

// 剥离 <think>…</think> 推理段（response 后处理）
function contentPostHandler(text: string): string {
    return text.replace(/^<think>[\s\S]*?<\/think>/, "");
}

// adapter：拥有 transport + 错误 + contentPostHandler；变化点全走 hooks
export async function chatCompletion(hooks: ChatHooks, message: any): Promise<string> {
    const { url, headers, body } = await (hooks.onRequest ?? openaiRequest)(message);

    const resp = await fetch(url, { method: method.POST, headers, body });

    if (!resp.ok) {
        throw new Error(`翻译失败: ${resp.status} ${resp.statusText} body: ${await resp.text()}`);
    }

    return contentPostHandler((hooks.onResponse ?? openaiResponse)(await resp.json()));
}

interface PendingChatItem {
    message: any;
    text: string;
    resolve: (value: string) => void;
    reject: (reason: unknown) => void;
}

interface PendingChatBatch {
    hooks: ChatHooks;
    items: PendingChatItem[];
    chars: number;
    timer: ReturnType<typeof setTimeout> | null;
}

const chatBatches = new Map<string, PendingChatBatch>();

function currentBatchKey(): string {
    const s = config.service;
    const model = config.model[s] || '';
    const customModel = config.customModel[s] || '';
    const endpoint = s === services.custom ? config.custom : proxyOr(urls[s] || '');
    return `${s}\0${config.to}\0${model}\0${customModel}\0${endpoint}`;
}

function flushChatBatch(key: string) {
    const batch = chatBatches.get(key);
    if (!batch) return;
    chatBatches.delete(key);
    if (batch.timer) {
        clearTimeout(batch.timer);
        batch.timer = null;
    }

    const { hooks, items } = batch;
    if (items.length === 1) {
        const only = items[0];
        chatCompletion(hooks, only.message).then(only.resolve, only.reject);
        return;
    }

    const texts = items.map(item => item.text);
    const mergedMessage = {
        ...items[0].message,
        origin: formatBatchSegments(texts),
        _extraSystem: BATCH_SYSTEM_INSTRUCTION,
    };

    chatCompletion(hooks, mergedMessage).then(
        async output => {
            const parsed = parseBatchSegments(output, texts);
            if (parsed) {
                items.forEach((item, i) => item.resolve(parsed[i]));
                return;
            }
            // 模型未按标记完整输出时回退逐段请求，保证译文准确性
            await Promise.all(items.map(item =>
                chatCompletion(hooks, item.message).then(item.resolve, item.reject),
            ));
        },
        error => {
            items.forEach(item => item.reject(error));
        },
    );
}

// 把 hooks 包成一个带微批处理的 ServiceFunction（单条或超长/含标记直接发送）
const chat = (hooks: ChatHooks = {}) => (message: any): Promise<string> => {
    const text = String(message?.origin ?? '');
    if (text.length > CHAT_BATCH_MAX_CHARS || hasSegmentMarker(text)) {
        return chatCompletion(hooks, message);
    }

    const key = currentBatchKey();
    const existing = chatBatches.get(key);
    if (existing && (existing.items.length >= CHAT_BATCH_MAX_ITEMS || existing.chars + text.length > CHAT_BATCH_MAX_CHARS)) {
        flushChatBatch(key);
    }

    return new Promise<string>((resolve, reject) => {
        let batch = chatBatches.get(key);
        if (!batch) {
            batch = { hooks, items: [], chars: 0, timer: null };
            chatBatches.set(key, batch);
        }
        batch.items.push({ message, text, resolve, reject });
        batch.chars += text.length;

        if (batch.items.length >= CHAT_BATCH_MAX_ITEMS || batch.chars >= CHAT_BATCH_MAX_CHARS) {
            flushChatBatch(key);
        } else if (!batch.timer) {
            batch.timer = setTimeout(() => flushChatBatch(key), CHAT_BATCH_WINDOW_MS);
        }
    });
};

export function resetChatBatchForTest(): void {
    for (const batch of chatBatches.values()) {
        if (batch.timer) clearTimeout(batch.timer);
    }
    chatBatches.clear();
}

// 大模型服务通过 chatCompletion 统一分发。
export const chatServices: Record<string, (message: any) => Promise<any>> = {
    // OpenRouter：附加 X-Title 头
    [services.openrouter]: chat({
        onRequest: (m) => ({
            ...openaiRequest(m),
            headers: { ...bearerHeaders(config.token[config.service]), "X-Title": "bilingual translate" },
        }),
    }),

    // DeepSeek：deepseek-reasoner 不带 temperature
    [services.deepseek]: chat({ onRequest: (m) => ({ ...openaiRequest(m), body: deepseekMsgTemplate(m.origin, m._extraSystem) }) }),

    // 自定义接口：使用配置的服务地址
    [services.custom]: chat({ onRequest: (m) => ({ ...openaiRequest(m), url: config.custom }) }),
};
