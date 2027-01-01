import { compareRequestOrder, requestOrder, type RequestOrder } from '../translate/priority';
import type { ProviderTask } from './request';

// 页面只控制准备中的段数。这里在所有标签页、协议、拆批与重试之间分配真实网络名额。
interface Waiting {
    task: ProviderTask;
    order: RequestOrder;
    run: () => Promise<void>;
}
const waiting: Waiting[] = [];
let active = 0;

function drain() {
    while (waiting.length && active < waiting[0].task.limit()) {
        active++;
        void waiting.shift()!.run();
    }
}

function schedule<T>(task: ProviderTask, work: () => Promise<T>): Promise<T> {
    const { signal } = task;
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const cancel = () => {
            const index = waiting.indexOf(job);
            if (index >= 0) waiting.splice(index, 1);
            reject(signal.reason);
        };
        const job: Waiting = {
            task,
            order: requestOrder(task.priority, task.batchOrder),
            async run() {
                signal.removeEventListener('abort', cancel);
                try {
                    signal.throwIfAborted();
                    task.check();
                    resolve(await work());
                } catch (e) {
                    reject(e);
                } finally {
                    active--;
                    drain();
                }
            },
        };
        signal.addEventListener('abort', cancel, { once: true });
        const index = waiting.findIndex(other => compareRequestOrder(other.order, job.order) > 0);
        if (index < 0) waiting.push(job);
        else waiting.splice(index, 0, job);
        drain();
    });
}

export class NetworkError extends Error {
    constructor(readonly status: number, readonly retryAfter = 0) {
        super(status ? '翻译服务返回 HTTP ' + status : '网络请求失败');
    }

    get retryable() {
        return !this.status || this.status === 408 || this.status === 429 || this.status >= 500;
    }
}

// 响应体可能包含原文和服务端私有信息，不把它拼到异常或页面提示中。
export async function checkedFetch(url: string, init: RequestInit): Promise<Response> {
    init.signal?.throwIfAborted();
    let response: Response;
    try {
        response = await fetch(url, init);
    } catch (error) {
        init.signal?.throwIfAborted();
        if (error instanceof TypeError) throw new NetworkError(0);
        throw error;
    }
    if (!response.ok) {
        const after = response.headers?.get('Retry-After');
        const duration = after ? (/^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now()) : 0;
        await response.body?.cancel().catch(() => {});
        throw new NetworkError(response.status, Math.max(0, duration || 0));
    }
    return response;
}

function delay(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', abort);
            resolve();
        }, ms);
        function abort() {
            clearTimeout(timer);
            reject(signal.reason);
        }
        signal.addEventListener('abort', abort, { once: true });
    });
}

export async function withNetworkSlot<T>(task: ProviderTask, work: () => Promise<T>): Promise<T> {
    for (let retry = 0; ; retry++) {
        try {
            return await schedule(task, work);
        } catch (error) {
            task.signal.throwIfAborted();
            if (!(error instanceof NetworkError) || !error.retryable || retry >= 2 || error.retryAfter > 45_000) throw error;
            // 退避期间归还名额，下一次尝试也要排队并重新校验配置。
            await delay(Math.max(500 * 2 ** retry, error.retryAfter), task.signal);
        }
    }
}
