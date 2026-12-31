import type { ProviderTask } from './request';
import { withNetworkSlot } from './network';

interface Item {
    task: ProviderTask;
    resolve: (value: string) => void;
    reject: (err: unknown) => void;
}

interface Batch {
    items: Item[];
    chars: number;
    timer: ReturnType<typeof setTimeout>;
}

// 取到网络名额和认证后才确定发送的原文。已外发的批次只在无人等待时中止。
export function batchProvider(options: {
    size: number;
    chars: number;
    delay: number;
    single?: (text: string) => boolean;
    send: (task: ProviderTask, texts: () => string[]) => Promise<string[] | undefined>;
}) {
    const batches = new Map<string, Batch>();

    async function send(items: Item[]) {
        const live = () => items.filter(item => !item.task.signal.aborted);
        const head = live()[0]?.task;
        if (!head) return;
        const controller = new AbortController();
        const task = { ...head, signal: controller.signal };
        const abort = () => { if (!live().length) controller.abort(); };
        items.forEach(item => item.task.signal.addEventListener('abort', abort));
        let submitted: Item[] = [];
        try {
            const results = await withNetworkSlot(task, () => options.send(task, () => {
                task.signal.throwIfAborted();
                task.check();
                submitted = live();
                return submitted.map(item => item.task.origin);
            }));
            if (!results || results.length !== submitted.length) {
                if (submitted.length === 1) throw new Error('翻译结果不完整');
                for (const item of submitted) void send([item]);
                return;
            }
            submitted.forEach((item, i) => item.resolve(results[i]));
        } catch (error) {
            items.forEach(item => item.reject(error));
        } finally {
            items.forEach(item => item.task.signal.removeEventListener('abort', abort));
        }
    }

    function flush(key: string) {
        const batch = batches.get(key);
        if (!batch) return;
        clearTimeout(batch.timer);
        batches.delete(key);
        void send(batch.items);
    }

    return (task: ProviderTask) => new Promise<string>((resolve, reject) => {
        const { origin, batchKey: key, signal } = task;
        signal.throwIfAborted();
        const cancel = () => {
            const batch = batches.get(key);
            if (batch && batch.items.includes(item)) {
                batch.items.splice(batch.items.indexOf(item), 1);
                batch.chars -= origin.length;
                if (!batch.items.length) flush(key);
            }
            reject(signal.reason);
        };
        const item: Item = {
            task,
            resolve(value) { signal.removeEventListener('abort', cancel); resolve(value); },
            reject(error) { signal.removeEventListener('abort', cancel); reject(error); },
        };
        signal.addEventListener('abort', cancel, { once: true });
        if (task.purpose === 'test' || task.purpose === 'input' || task.priority === 'current' || origin.length > options.chars || options.single?.(origin)) {
            void send([item]);
            return;
        }
        let batch = batches.get(key);
        if (batch && batch.chars + origin.length > options.chars) {
            flush(key);
            batch = undefined;
        }
        if (!batch) {
            batch = { items: [], chars: 0, timer: setTimeout(() => flush(key), options.delay) };
            batches.set(key, batch);
        }
        batch.items.push(item);
        batch.chars += origin.length;
        if (batch.items.length >= options.size || batch.chars >= options.chars || task.priority === 'interactive') flush(key);
    });
}
