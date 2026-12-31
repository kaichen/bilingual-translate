import type { ProviderTask } from './request';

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

// 各协议独立编解码。响应边界不可信时返回 undefined，按原始任务逐条回退。
export function batchProvider(options: {
    size: number;
    chars: number;
    delay: number;
    single?: (text: string) => boolean;
    send: (task: ProviderTask, texts: string[]) => Promise<string[] | undefined>;
}) {
    const batches = new Map<string, Batch>();

    async function send(items: Item[]) {
        try {
            const task = items[0].task;
            task.check();
            const results = await options.send(task, items.map(item => item.task.origin));
            if (!results || results.length !== items.length) {
                if (items.length === 1) throw new Error('翻译结果不完整');
                for (const item of items) void send([item]);
                return;
            }
            items.forEach((item, i) => item.resolve(results[i]));
        } catch (error) {
            items.forEach(item => item.reject(error));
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
        const { origin, batchKey: key } = task;
        const item = { task, resolve, reject };
        if (task.purpose === 'test' || origin.length > options.chars || options.single?.(origin)) {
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
        if (batch.items.length >= options.size || batch.chars >= options.chars) flush(key);
    });
}
