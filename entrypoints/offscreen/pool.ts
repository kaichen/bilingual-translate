import { packStore } from '../providers/tinytranslate/store';
import type { OffscreenCommand, PackKind, WorkerCommand, WorkerEvent } from '../providers/tinytranslate/types';
import { pickCompatibleWasm } from './worker';

type Job = Extract<OffscreenCommand, { type: 'translate' | 'warmup' }>;
type Reply = Extract<WorkerEvent, { type: 'done' | 'cancelled' }>;
interface Request {
    job: Job;
    resolve: (result?: Reply) => void;
    reject: (error: unknown) => void;
    cancelled?: boolean;
}

export interface CompiledWasmModule {
    variant: string;
    module: WebAssembly.Module;
}

type ModuleLoader = () => Promise<CompiledWasmModule>;

function defaultModuleLoader(): ModuleLoader | undefined {
    const hasChromeUrl = typeof (globalThis as { chrome?: { runtime?: { getURL?: unknown } } }).chrome?.runtime?.getURL === 'function';
    if (!hasChromeUrl || typeof WebAssembly?.compile !== 'function' || typeof globalThis.fetch !== 'function') {
        return undefined;
    }
    return async () => {
        const picked = await pickCompatibleWasm();
        const module = await WebAssembly.compile(picked.bytes);
        return { variant: picked.variant, module };
    };
}

// 每槽至多一个在途命令。模型加载和推理串行，取消可旁路。
class Slot {
    worker?: Worker;
    current?: Request;
    private loaded = new Set<string>();
    private reject?: (error: Error) => void;
    private translating = false;
    private cancelling?: ReturnType<typeof setTimeout>;

    reset() {
        this.worker?.terminate();
        this.worker = undefined;
        this.loaded.clear();
        this.reject?.(new Error('TinyTranslate Worker 已终止'));
    }

    cancel() {
        if (!this.current || this.current.cancelled) return;
        this.current.cancelled = true;
        const job = this.current.job;
        if (job.type === 'translate' && this.worker) {
            if (this.translating) this.worker.postMessage({ type: 'cancel', id: job.id });
            this.cancelling = setTimeout(() => this.reset(), 2500);
        }
    }

    private async send(cmd: WorkerCommand): Promise<WorkerEvent> {
        const worker = this.worker!;
        try {
            return await new Promise<WorkerEvent>((resolve, reject) => {
                this.reject = reject;
                worker.onmessage = ({ data }: MessageEvent<WorkerEvent>) => {
                    if (data.type === 'error') reject(new Error(data.error));
                    else resolve(data);
                };
                worker.onerror = event => reject(new Error(event.message || 'TinyTranslate Worker 运行异常'));
                worker.onmessageerror = () => reject(new Error('Worker 消息解析失败'));
                const transfer: Transferable[] = 'buf' in cmd
                    ? [cmd.buf]
                    : cmd.type === 'loadPacks'
                        ? [
                            ...(cmd.core ? [cmd.core] : []),
                            ...cmd.packs.map(p => p.buf),
                        ]
                        : [];
                worker.postMessage(cmd, transfer);
            });
        } finally {
            this.reject = undefined;
        }
    }

    async prepare(
        create: () => Worker,
        threads: number,
        single: () => void,
        getSharedModule: (() => Promise<CompiledWasmModule | undefined>) | undefined,
        getPackBytes: (files: string[]) => Promise<Map<string, ArrayBuffer>>,
    ) {
        if (!this.worker) {
            this.worker = create();
            const timer = setTimeout(() => this.reset(), 15000);
            try {
                const shared = threads === 1 && getSharedModule ? await getSharedModule() : undefined;
                if (this.current?.cancelled) return;
                const ready = await this.send(
                    shared
                        ? { type: 'init', threads, module: shared.module, variant: shared.variant }
                        : { type: 'init', threads },
                );
                if (ready.type === 'ready' && (ready.variant === 'simd' || ready.variant === 'scalar')) single();
            } finally {
                clearTimeout(timer);
            }
        }
        const { job } = this.current!;
        const needed: Array<{ kind: PackKind; lang: string; file: string }> = [
            { kind: 'core', lang: 'core', file: 'core.ttpack' },
        ];
        if (job.src && job.tgt) {
            needed.push(
                { kind: 'lang', lang: job.src, file: `${job.src}.ttpack` },
                { kind: 'in', lang: job.src, file: `${job.src}_in.ttpack` },
                { kind: 'lang', lang: job.tgt, file: `${job.tgt}.ttpack` },
                { kind: 'out', lang: job.tgt, file: `${job.tgt}_out.ttpack` },
            );
        }
        const toLoad = needed.filter(item => !this.loaded.has(item.file));
        if (toLoad.length === 0) return;

        const buffers = await getPackBytes(toLoad.map(item => item.file));
        if (this.current?.cancelled) return;
        for (const item of toLoad) {
            if (!buffers.has(item.file)) {
                throw new Error(`TinyTranslate 本地模型尚未就绪（缺少：${item.file}），请前往设置页面下载模型`);
            }
        }

        if (toLoad.length === 1) {
            const only = toLoad[0];
            const buf = buffers.get(only.file)!.slice(0);
            await this.send(
                only.kind === 'core'
                    ? { type: 'loadCore', buf }
                    : { type: 'loadPack', kind: only.kind, lang: only.lang, buf },
            );
            this.loaded.add(only.file);
            return;
        }

        let coreBuf: ArrayBuffer | undefined;
        const packs: Array<{ kind: Exclude<PackKind, 'core'>; lang: string; buf: ArrayBuffer }> = [];
        for (const item of toLoad) {
            const buf = buffers.get(item.file)!.slice(0);
            if (item.kind === 'core') coreBuf = buf;
            else packs.push({ kind: item.kind, lang: item.lang, buf });
        }
        await this.send({ type: 'loadPacks', core: coreBuf, packs });
        for (const item of toLoad) this.loaded.add(item.file);
    }

    async infer(job: Job) {
        if (job.type === 'warmup' || this.current?.cancelled) return;
        this.translating = true;
        const result = await this.send(job);
        if (result.type !== 'done' && result.type !== 'cancelled') throw new Error('Worker 响应异常');
        return result;
    }

    finish() {
        this.translating = false;
        clearTimeout(this.cancelling);
        this.current = undefined;
    }
}

export class WorkerPool {
    private readonly slots: Slot[];
    private readonly queue: Request[] = [];
    private readonly moduleLoader?: ModuleLoader;
    private sharedModulePromise?: Promise<CompiledWasmModule | undefined>;
    private readonly packCache = new Map<string, ArrayBuffer>();
    private limit: number;

    constructor(
        private create: () => Worker,
        size: number,
        private threads = 1,
        options: { loadModule?: ModuleLoader } = {},
    ) {
        this.slots = Array.from({ length: size }, () => new Slot());
        this.limit = threads > 1 ? 1 : size;
        this.moduleLoader = options.loadModule ?? defaultModuleLoader();
    }

    private getSharedModule(): Promise<CompiledWasmModule | undefined> {
        if (!this.moduleLoader) return Promise.resolve(undefined);
        if (!this.sharedModulePromise) {
            const loader = this.moduleLoader;
            this.sharedModulePromise = loader().catch(() => {
                this.sharedModulePromise = undefined;
                return undefined;
            });
        }
        return this.sharedModulePromise;
    }

    private async getPackBytes(files: string[]): Promise<Map<string, ArrayBuffer>> {
        const result = new Map<string, ArrayBuffer>();
        const missing: string[] = [];
        for (const file of files) {
            const hit = this.packCache.get(file);
            if (hit) result.set(file, hit);
            else missing.push(file);
        }
        if (missing.length > 0) {
            const fetched = await packStore.getPacks(missing);
            for (const [file, record] of fetched) {
                this.packCache.set(file, record.bytes);
                result.set(file, record.bytes);
            }
        }
        return result;
    }

    run(job: Job): Promise<Reply | undefined> {
        return new Promise((resolve, reject) => {
            if (job.type === 'warmup' && this.slots.some(s => s.current || s.worker)) return resolve(undefined);
            this.queue.push({ job, resolve, reject });
            this.drain();
        });
    }

    cancel(id: string) {
        const matches = (r?: Request) => r?.job.type === 'translate' && r.job.id === id;
        const index = this.queue.findIndex(matches);
        if (index >= 0) this.queue.splice(index, 1)[0].resolve({ type: 'cancelled', id });
        else this.slots.find(slot => matches(slot.current))?.cancel();
    }

    dispose() {
        for (const r of this.queue.splice(0)) r.reject(new Error('本地引擎已释放'));
        for (const slot of this.slots) {
            slot.cancel();
            slot.reset();
        }
        this.packCache.clear();
        this.sharedModulePromise = undefined;
    }

    private drain() {
        for (let i = 0; i < this.limit && this.queue.length; i++) {
            const slot = this.slots[i];
            if (slot.current) continue;
            // 首条请求复用正在预热的主槽，避免为同一次冷启动重复加载 core。
            if (i === 1 && this.slots[0].current?.job.type === 'warmup' && this.queue.length === 1) break;
            const request = this.queue.shift()!;
            slot.current = request;
            void this.execute(slot, request);
        }
    }

    private async execute(slot: Slot, request: Request) {
        const { job } = request;
        let prepared = false;
        try {
            await slot.prepare(
                this.create,
                this.threads,
                () => { this.limit = 1; },
                this.moduleLoader ? () => this.getSharedModule() : undefined,
                files => this.getPackBytes(files),
            );
            if (this.slots.indexOf(slot) >= this.limit && !request.cancelled) {
                this.queue.unshift(request);
                return;
            }
            prepared = true;
            const reply = await slot.infer(job);
            if (reply?.type === 'done') {
                reply.backend = this.threads > 1 ? 'wasm-mt' : this.limit > 1 ? 'wasm-pool' : 'wasm-single';
            }
            request.resolve(request.cancelled && job.type === 'translate' ? { type: 'cancelled', id: job.id } : reply);
        } catch (error) {
            slot.reset();
            if (request.cancelled) {
                request.resolve(job.type === 'translate' ? { type: 'cancelled', id: job.id } : undefined);
            } else if (this.threads > 1) {
                // MT 初始化或并行计算失败，销毁整组共享内存后从头重试。
                this.threads = 1;
                this.limit = this.slots.length;
                this.queue.unshift(request);
            } else if (!prepared && slot !== this.slots[0]) {
                // 资源不足时只保留主槽。其他正在运行的请求自行结束。
                this.limit = 1;
                this.queue.unshift(request);
            } else {
                request.reject(error);
            }
        } finally {
            if (this.slots.indexOf(slot) >= this.limit) slot.reset();
            slot.finish();
            this.drain();
        }
    }
}
