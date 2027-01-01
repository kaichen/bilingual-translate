import type { WorkerCommand, WorkerEvent } from '../providers/tinytranslate/types';

export const WASM_CANDIDATES = [
    { variant: 'relaxed', path: 'wasm/tinytranslate-relaxed.wasm' },
    { variant: 'simd', path: 'wasm/tinytranslate.wasm' },
    { variant: 'scalar', path: 'wasm/tinytranslate-scalar.wasm' },
] as const;

export interface TinyTranslateWasmExports {
    memory: WebAssembly.Memory;
    tinytranslate_alloc(n: number): number;
    tinytranslate_dealloc(p: number, n: number): void;
    tinytranslate_core_load(data: number, len: number, err: number, errLen: number): number;
    tinytranslate_core_free(core: number): void;
    tinytranslate_load(
        core: number,
        srcLang: number,
        srcLangLen: number,
        srcIn: number,
        srcInLen: number,
        tgtLang: number,
        tgtLangLen: number,
        tgtOut: number,
        tgtOutLen: number,
        err: number,
        errLen: number,
    ): number;
    tinytranslate_free(tr: number): void;
    tinytranslate_stream_new(
        tr: number,
        text: number,
        textLen: number,
        isHtml: number,
        beam: number,
        ctrlMask: number,
    ): number;
    tinytranslate_stream_next(stream: number): number;
    tinytranslate_stream_free(stream: number): void;
}

export function resolveWasmUrl(path: string): string {
    const chromeRuntime = (globalThis as { chrome?: { runtime?: { getURL?: (p: string) => string } } }).chrome?.runtime;
    if (typeof chromeRuntime?.getURL === 'function') {
        return chromeRuntime.getURL(path);
    }
    if (typeof globalThis.location?.origin === 'string' && globalThis.location.origin !== 'null') {
        return new URL(`/${path}`, globalThis.location.origin).href;
    }
    return path;
}

export async function pickCompatibleWasm(
    options: {
        fetchImpl?: typeof fetch;
        validate?: (bytes: BufferSource) => boolean;
        resolveUrl?: (path: string) => string;
    } = {},
): Promise<{ variant: string; bytes: ArrayBuffer }> {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const validate = options.validate ?? WebAssembly.validate;
    const resolveUrl = options.resolveUrl ?? resolveWasmUrl;

    const errors: string[] = [];
    for (const candidate of WASM_CANDIDATES) {
        try {
            const url = resolveUrl(candidate.path);
            const response = await fetchImpl(url);
            if (!response.ok) {
                errors.push(`${candidate.variant}: HTTP ${response.status}`);
                continue;
            }
            const bytes = await response.arrayBuffer();
            if (validate(bytes)) {
                return { variant: candidate.variant, bytes };
            }
            errors.push(`${candidate.variant}: WebAssembly.validate returned false`);
        } catch (error) {
            errors.push(`${candidate.variant}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    throw new Error(`未找到兼容的 TinyTranslate WASM 构建（${errors.join('；')}）`);
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

export class TinyTranslateWasmRunner {
    private corePtr = 0;
    private trPtr = 0;
    private activePair = '';
    private readonly langBufs = new Map<string, Uint8Array>();
    private readonly inBufs = new Map<string, Uint8Array>();
    private readonly outBufs = new Map<string, Uint8Array>();
    private readonly cancelledIds = new Set<string>();

    constructor(
        private readonly exports: TinyTranslateWasmExports,
        private readonly yieldTurn: () => Promise<void> = yieldToEventLoop,
    ) {}

    private mem(): Uint8Array {
        return new Uint8Array(this.exports.memory.buffer);
    }

    private readCString(ptr: number): string {
        if (!ptr) return '';
        const view = this.mem();
        let end = ptr;
        while (end < view.length && view[end] !== 0) end++;
        return textDecoder.decode(view.subarray(ptr, end));
    }

    private putBytes(bytes: Uint8Array): [number, number] {
        const ptr = this.exports.tinytranslate_alloc(bytes.length);
        if (!ptr) {
            throw new Error(`WASM 内存分配失败（${bytes.length} 字节）`);
        }
        this.mem().set(bytes, ptr);
        return [ptr, bytes.length];
    }

    private freeBuf([ptr, len]: [number, number]): void {
        if (ptr) this.exports.tinytranslate_dealloc(ptr, len);
    }

    hasCore(): boolean {
        return this.corePtr !== 0;
    }

    loadCore(buf: ArrayBuffer): number {
        if (this.corePtr) return 0;
        const start = performance.now();
        const data = this.putBytes(new Uint8Array(buf));
        const err = this.exports.tinytranslate_alloc(256);
        try {
            if (err) this.mem()[err] = 0;
            const ptr = this.exports.tinytranslate_core_load(data[0], data[1], err, err ? 256 : 0);
            if (!ptr) {
                const reason = err ? this.readCString(err) : '';
                throw new Error(reason || '加载 core.ttpack 失败');
            }
            this.corePtr = ptr;
            return performance.now() - start;
        } finally {
            this.freeBuf(data);
            if (err) this.exports.tinytranslate_dealloc(err, 256);
        }
    }

    loadPack(kind: 'lang' | 'in' | 'out', lang: string, buf: ArrayBuffer): void {
        const bytes = new Uint8Array(buf);
        if (kind === 'lang') this.langBufs.set(lang, bytes);
        else if (kind === 'in') this.inBufs.set(lang, bytes);
        else this.outBufs.set(lang, bytes);
    }

    private ensurePair(src: string, tgt: string): void {
        const key = `${src}->${tgt}`;
        if (this.activePair === key && this.trPtr) return;
        if (!this.corePtr) throw new Error('核心模型 core.ttpack 尚未加载');

        const srcLang = this.langBufs.get(src);
        const srcIn = this.inBufs.get(src);
        const tgtLang = this.langBufs.get(tgt);
        const tgtOut = this.outBufs.get(tgt);
        if (!srcLang || !srcIn || !tgtLang || !tgtOut) {
            throw new Error(`缺少语言包（${key}）`);
        }

        if (this.trPtr) {
            this.exports.tinytranslate_free(this.trPtr);
            this.trPtr = 0;
            this.activePair = '';
        }

        const a = this.putBytes(srcLang);
        const b = this.putBytes(srcIn);
        const c = this.putBytes(tgtLang);
        const d = this.putBytes(tgtOut);
        const err = this.exports.tinytranslate_alloc(256);
        try {
            if (err) this.mem()[err] = 0;
            const tr = this.exports.tinytranslate_load(
                this.corePtr,
                a[0], a[1],
                b[0], b[1],
                c[0], c[1],
                d[0], d[1],
                err, err ? 256 : 0,
            );
            if (!tr) {
                const reason = err ? this.readCString(err) : '';
                throw new Error(reason || `加载翻译模型 ${key} 失败`);
            }
            this.trPtr = tr;
            this.activePair = key;
        } finally {
            this.freeBuf(a);
            this.freeBuf(b);
            this.freeBuf(c);
            this.freeBuf(d);
            if (err) this.exports.tinytranslate_dealloc(err, 256);
        }
    }

    cancel(id: string): void {
        this.cancelledIds.add(id);
    }

    async translate(req: {
        id: string;
        src: string;
        tgt: string;
        text: string;
        isHtml: boolean;
        beam: number;
        ctrlMask: number;
    }): Promise<{ cancelled: true } | { cancelled: false; text: string; ms: number; steps: number }> {
        if (this.cancelledIds.delete(req.id)) {
            return { cancelled: true };
        }
        this.ensurePair(req.src, req.tgt);

        const utf8 = textEncoder.encode(req.text);
        const input = this.putBytes(utf8);
        const t0 = performance.now();
        try {
            if (this.cancelledIds.delete(req.id)) {
                return { cancelled: true };
            }
            const stream = this.exports.tinytranslate_stream_new(
                this.trPtr,
                input[0],
                input[1],
                req.isHtml ? 1 : 0,
                req.beam,
                req.ctrlMask,
            );
            if (!stream) {
                throw new Error('无法创建 TinyTranslate 翻译流');
            }
            let last = '';
            let steps = 0;
            try {
                for (;;) {
                    if (this.cancelledIds.delete(req.id)) {
                        return { cancelled: true };
                    }
                    const ptr = this.exports.tinytranslate_stream_next(stream);
                    if (!ptr) break;
                    last = this.readCString(ptr);
                    steps++;
                    await this.yieldTurn();
                }
            } finally {
                this.exports.tinytranslate_stream_free(stream);
            }
            return { cancelled: false, text: last, ms: performance.now() - t0, steps };
        } finally {
            this.freeBuf(input);
            this.cancelledIds.delete(req.id);
        }
    }

    dispose(): void {
        if (this.trPtr) {
            this.exports.tinytranslate_free(this.trPtr);
            this.trPtr = 0;
        }
        if (this.corePtr) {
            this.exports.tinytranslate_core_free(this.corePtr);
            this.corePtr = 0;
        }
        this.activePair = '';
        this.langBufs.clear();
        this.inBufs.clear();
        this.outBufs.clear();
        this.cancelledIds.clear();
    }
}

// 仅在 Dedicated Worker 上下文里自动绑定 onmessage，便于单测直接导入纯逻辑。
const workerScopeCtor = (globalThis as { WorkerGlobalScope?: abstract new (...args: never[]) => unknown }).WorkerGlobalScope;
const isDedicatedWorker = typeof workerScopeCtor === 'function'
    && typeof self !== 'undefined'
    && self instanceof workerScopeCtor;

if (isDedicatedWorker) {
    let runner: TinyTranslateWasmRunner | null = null;
    const post = (msg: WorkerEvent) => self.postMessage(msg);

    self.onmessage = async (event: MessageEvent<WorkerCommand>) => {
        const msg = event.data;
        try {
            if (msg.type === 'init') {
                const picked = await pickCompatibleWasm();
                const module = await WebAssembly.compile(picked.bytes);
                const instance = await WebAssembly.instantiate(module, {});
                runner = new TinyTranslateWasmRunner(instance.exports as unknown as TinyTranslateWasmExports);
                post({ type: 'ready', variant: picked.variant });
            } else if (msg.type === 'loadCore') {
                if (!runner) throw new Error('TinyTranslate WASM 尚未初始化');
                const ms = runner.loadCore(msg.buf);
                post({ type: 'coreLoaded', ms });
            } else if (msg.type === 'loadPack') {
                if (!runner) throw new Error('TinyTranslate WASM 尚未初始化');
                runner.loadPack(msg.kind, msg.lang, msg.buf);
                post({ type: 'packLoaded', kind: msg.kind, lang: msg.lang });
            } else if (msg.type === 'translate') {
                if (!runner) throw new Error('TinyTranslate WASM 尚未初始化');
                const result = await runner.translate(msg);
                if (result.cancelled) {
                    post({ type: 'cancelled', id: msg.id });
                } else {
                    post({ type: 'done', id: msg.id, text: result.text, ms: result.ms, steps: result.steps });
                }
            } else if (msg.type === 'cancel') {
                runner?.cancel(msg.id);
            } else if (msg.type === 'dispose') {
                runner?.dispose();
                runner = null;
            }
        } catch (error) {
            post({
                type: 'error',
                id: 'id' in msg ? msg.id : undefined,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    };
}
