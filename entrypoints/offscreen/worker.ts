import { loadThreaded, runHelper, type HelperInit } from './threads';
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
    tinytranslate_stream_step_n?(stream: number, maxSteps: number): number;
    tinytranslate_stream_result?(stream: number): number;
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

export const DEFAULT_YIELD_SLICE_MS = 12;

interface YieldController {
    yieldTurn: () => Promise<void>;
    close: () => void;
}

function createMessageChannelYielder(): YieldController {
    // 浏览器 Worker 中复用单实例 MessageChannel 让出事件循环，避免 setTimeout(0) 嵌套 4ms clamping。
    if (typeof MessageChannel !== 'function') {
        return {
            yieldTurn: () => new Promise<void>(resolve => setTimeout(resolve, 0)),
            close: () => {},
        };
    }
    const channel = new MessageChannel();
    const pending: Array<() => void> = [];
    channel.port1.onmessage = () => {
        const resolve = pending.shift();
        resolve?.();
    };
    return {
        yieldTurn: () => new Promise<void>(resolve => {
            pending.push(resolve);
            channel.port2.postMessage(undefined);
        }),
        close: () => {
            channel.port1.onmessage = null;
            channel.port1.close();
            channel.port2.close();
            while (pending.length > 0) {
                pending.shift()?.();
            }
        },
    };
}

// 只检查连续重复的尾部。至少 48 字符、8 个周期；保留源文中的合法重复。
function repeatingTail(text: string): boolean {
    for (let width = 1; width <= Math.min(48, text.length / 8); width++) {
        const count = Math.max(8, Math.ceil(48 / width));
        if (text.endsWith(text.slice(-width).repeat(count))) return true;
    }
    return false;
}

export class TinyTranslateWasmRunner {
    private corePtr = 0;
    private readonly pairs = new Map<string, number>();
    private readonly langBufs = new Map<string, Uint8Array>();
    private readonly inBufs = new Map<string, Uint8Array>();
    private readonly outBufs = new Map<string, Uint8Array>();
    private readonly cancelledIds = new Set<string>();
    private defaultYielder: YieldController | null = null;
    private readonly customYieldTurn?: () => Promise<void>;
    private readonly yieldSliceMs: number;

    constructor(
        private readonly exports: TinyTranslateWasmExports,
        yieldTurn?: () => Promise<void>,
        yieldSliceMs?: number,
    ) {
        this.customYieldTurn = yieldTurn;
        // 显式注入 yieldTurn 且未指定 yieldSliceMs 时默认 0ms，兼容既有单测“每步让出”；
        // 生产默认路径（MessageChannel）使用 12ms 时间片避免高频无谓让出。
        this.yieldSliceMs = yieldSliceMs ?? (yieldTurn ? 0 : DEFAULT_YIELD_SLICE_MS);
    }

    private yieldTurn(): Promise<void> {
        if (this.customYieldTurn) {
            return this.customYieldTurn();
        }
        if (!this.defaultYielder) {
            this.defaultYielder = createMessageChannelYielder();
        }
        return this.defaultYielder.yieldTurn();
    }

    private mem(): Uint8Array {
        return new Uint8Array(this.exports.memory.buffer);
    }

    private readCString(ptr: number): string {
        if (!ptr) return '';
        const view = this.mem();
        let end = ptr;
        while (end < view.length && view[end] !== 0) end++;
        // Chrome 的 TextDecoder 不接受共享内存视图。
        return textDecoder.decode(view.buffer instanceof ArrayBuffer ? view.subarray(ptr, end) : view.slice(ptr, end));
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

    private ensurePair(src: string, tgt: string): number {
        const key = `${src}->${tgt}`;
        const cached = this.pairs.get(key);
        if (cached) {
            this.pairs.delete(key);
            this.pairs.set(key, cached);
            return cached;
        }
        if (!this.corePtr) throw new Error('核心模型 core.ttpack 尚未加载');

        const srcLang = this.langBufs.get(src);
        const srcIn = this.inBufs.get(src);
        const tgtLang = this.langBufs.get(tgt);
        const tgtOut = this.outBufs.get(tgt);
        if (!srcLang || !srcIn || !tgtLang || !tgtOut) {
            throw new Error(`缺少语言包（${key}）`);
        }

        if (this.pairs.size >= 3) {
            const [oldest, ptr] = this.pairs.entries().next().value!;
            this.pairs.delete(oldest);
            this.exports.tinytranslate_free(ptr);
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
            this.pairs.set(key, tr);
            return tr;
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
        const trPtr = this.ensurePair(req.src, req.tgt);

        const utf8 = textEncoder.encode(req.text);
        const input = this.putBytes(utf8);
        const t0 = performance.now();
        try {
            if (this.cancelledIds.delete(req.id)) {
                return { cancelled: true };
            }
            const stream = this.exports.tinytranslate_stream_new(
                trPtr,
                input[0],
                input[1],
                req.isHtml ? 1 : 0,
                req.beam,
                req.ctrlMask,
            );
            if (!stream) {
                throw new Error('无法创建 TinyTranslate 翻译流');
            }
            let lastSample: string | undefined;
            let lastPtr = 0;
            let steps = 0;
            let lastYieldAt = performance.now();
            let text = '';
            try {
                if (typeof this.exports.tinytranslate_stream_step_n === 'function'
                    && typeof this.exports.tinytranslate_stream_result === 'function') {
                    for (;;) {
                        if (this.cancelledIds.delete(req.id)) {
                            return { cancelled: true };
                        }
                        const progressed = this.exports.tinytranslate_stream_step_n(stream, 8);
                        if (this.cancelledIds.delete(req.id)) {
                            return { cancelled: true };
                        }
                        if (progressed === -2) {
                            throw new Error('TinyTranslate 检测到异常复读，已停止翻译');
                        }
                        if (progressed <= 0) break;
                        steps += progressed;
                        const now = performance.now();
                        if (now - lastYieldAt >= this.yieldSliceMs) {
                            await this.yieldTurn();
                            lastYieldAt = performance.now();
                        }
                    }
                    const ptr = this.exports.tinytranslate_stream_result(stream);
                    text = ptr ? this.readCString(ptr) : '';
                } else {
                    for (;;) {
                        if (this.cancelledIds.delete(req.id)) {
                            return { cancelled: true };
                        }
                        const ptr = this.exports.tinytranslate_stream_next(stream);
                        if (this.cancelledIds.delete(req.id)) {
                            return { cancelled: true };
                        }
                        if (!ptr) break;
                        lastPtr = ptr;
                        steps++;
                        if (steps >= 48 && steps % 16 === 0) {
                            const partial = this.readCString(ptr);
                            if (partial === lastSample || (repeatingTail(partial) && !repeatingTail(req.text))) {
                                throw new Error('TinyTranslate 检测到异常复读，已停止翻译');
                            }
                            lastSample = partial;
                        }
                        const now = performance.now();
                        if (now - lastYieldAt >= this.yieldSliceMs) {
                            await this.yieldTurn();
                            lastYieldAt = performance.now();
                        }
                    }
                    // 短句仅记指针，自然结束后、释放 stream 之前解码一次，避免每步重复 UTF-8 解码与释放后读取；
                    // readCString 内部会重新调用 this.mem()，免疫解码期间的 WASM memory grow。
                    text = lastPtr ? this.readCString(lastPtr) : '';
                }
            } finally {
                this.exports.tinytranslate_stream_free(stream);
            }
            return { cancelled: false, text, ms: performance.now() - t0, steps };
        } finally {
            this.freeBuf(input);
            this.cancelledIds.delete(req.id);
        }
    }

    dispose(): void {
        for (const ptr of this.pairs.values()) this.exports.tinytranslate_free(ptr);
        this.pairs.clear();
        if (this.corePtr) {
            this.exports.tinytranslate_core_free(this.corePtr);
            this.corePtr = 0;
        }
        this.langBufs.clear();
        this.inBufs.clear();
        this.outBufs.clear();
        this.cancelledIds.clear();
        this.defaultYielder?.close();
        this.defaultYielder = null;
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

    self.onmessage = async (event: MessageEvent<WorkerCommand | HelperInit>) => {
        const msg = event.data;
        try {
            if (msg.type === 'helper') {
                runHelper(msg);
            } else if (msg.type === 'init' && msg.threads && msg.threads > 1) {
                const wasm = await loadThreaded(resolveWasmUrl('wasm/tinytranslate-mt-relaxed.wasm'), msg.threads);
                runner = new TinyTranslateWasmRunner(wasm);
                post({ type: 'ready', variant: 'mt-relaxed' });
            } else if (msg.type === 'init') {
                let module: WebAssembly.Module;
                let variant: string;
                if (msg.module) {
                    module = msg.module;
                    variant = msg.variant ?? 'relaxed';
                } else {
                    const picked = await pickCompatibleWasm();
                    module = await WebAssembly.compile(picked.bytes);
                    variant = picked.variant;
                }
                const instance = await WebAssembly.instantiate(module, {});
                runner = new TinyTranslateWasmRunner(instance.exports as unknown as TinyTranslateWasmExports);
                post({ type: 'ready', variant });
            } else if (msg.type === 'loadCore') {
                if (!runner) throw new Error('TinyTranslate WASM 尚未初始化');
                const ms = runner.loadCore(msg.buf);
                post({ type: 'coreLoaded', ms });
            } else if (msg.type === 'loadPack') {
                if (!runner) throw new Error('TinyTranslate WASM 尚未初始化');
                runner.loadPack(msg.kind, msg.lang, msg.buf);
                post({ type: 'packLoaded', kind: msg.kind, lang: msg.lang });
            } else if (msg.type === 'loadPacks') {
                if (!runner) throw new Error('TinyTranslate WASM 尚未初始化');
                let ms = 0;
                if (msg.core) ms = runner.loadCore(msg.core);
                for (const pack of msg.packs) {
                    runner.loadPack(pack.kind, pack.lang, pack.buf);
                }
                post({ type: 'coreLoaded', ms });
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
