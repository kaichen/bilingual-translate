import { requestOrder } from '../../translate/priority';
import type { ProviderTask } from '../request';
import {
    formatBytesMiB,
    normalizeTinyTranslateLang,
    requiredPackFiles,
    requiredPacks,
    resolveSourceLanguage,
} from './lang';
import { translateWithMarkupProtection } from './markup';
import { packStore, TinyTranslatePackStore } from './store';
import {
    TINYTRANSLATE_PORT_NAME,
    type InferRequest,
    type LocalModelSettings,
    type LocalModelStatus,
    type OffscreenCommand,
    type OffscreenEvent,
    type PackRequirement,
} from './types';

export interface OffscreenPortLike {
    postMessage(message: OffscreenCommand): void;
    disconnect(): void;
    onMessage: {
        addListener(cb: (message: OffscreenEvent) => void): void;
    };
    onDisconnect: {
        addListener(cb: () => void): void;
    };
}

export interface OffscreenBridge {
    hasDocument(): Promise<boolean>;
    createDocument(): Promise<void>;
    closeDocument(): Promise<void>;
    connect(): OffscreenPortLike;
}

export function createChromeOffscreenBridge(): OffscreenBridge {
    const getChrome = () => (globalThis as { chrome?: typeof chrome }).chrome;
    return {
        async hasDocument(): Promise<boolean> {
            const c = getChrome();
            if (!c) return false;
            if (typeof c.runtime?.getContexts === 'function') {
                const contexts = await c.runtime.getContexts({
                    contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
                });
                return contexts.length > 0;
            }
            if (typeof c.offscreen?.hasDocument === 'function') {
                return c.offscreen.hasDocument();
            }
            return false;
        },
        async createDocument(): Promise<void> {
            const c = getChrome();
            if (!c?.offscreen?.createDocument) {
                throw new Error('当前浏览器不支持 Offscreen Document，无法运行 TinyTranslate 本地模型');
            }
            await c.offscreen.createDocument({
                url: 'offscreen.html',
                reasons: ['WORKERS' as chrome.offscreen.Reason],
                justification: '在独立后台线程运行 TinyTranslate 本地 WASM 翻译引擎',
            });
        },
        async closeDocument(): Promise<void> {
            const c = getChrome();
            if (!c?.offscreen?.closeDocument) return;
            await c.offscreen.closeDocument().catch(() => {});
        },
        connect(): OffscreenPortLike {
            const c = getChrome();
            if (!c?.runtime?.connect) {
                throw new Error('无法连接 TinyTranslate Offscreen 后台引擎');
            }
            return c.runtime.connect({ name: TINYTRANSLATE_PORT_NAME }) as unknown as OffscreenPortLike;
        },
    };
}

interface PendingRpc {
    id: string;
    resolve: (text: string) => void;
    reject: (error: unknown) => void;
    graceTimer?: ReturnType<typeof setTimeout>;
}

interface QueuedInfer {
    req: InferRequest;
    order: number;
    resolve: (text: string) => void;
    reject: (error: unknown) => void;
    cancel: () => void;
}

interface ActiveDownload {
    key: string;
    id: string;
    status: LocalModelStatus;
    promise: Promise<void>;
    listeners: Set<(status: LocalModelStatus) => void>;
    resolve: () => void;
    reject: (error: unknown) => void;
}

export interface TinyTranslateHostOptions {
    store?: TinyTranslatePackStore;
    bridge?: OffscreenBridge;
    idleMs?: number;
    cancelGraceMs?: number;
}

const DEFAULT_IDLE_MS = 60_000;
const DEFAULT_CANCEL_GRACE_MS = 3_000;

function phaseLabel(phase: Extract<OffscreenEvent, { type: 'downloadProgress' }>['phase']): string {
    switch (phase) {
        case 'downloading': return '正在下载';
        case 'decompressing': return '正在解压';
        case 'verifying': return '正在校验';
        case 'saving': return '正在保存';
    }
}

export class TinyTranslateHost {
    private readonly store: TinyTranslatePackStore;
    private readonly bridge: OffscreenBridge;
    private readonly idleMs: number;
    private readonly cancelGraceMs: number;

    private port: OffscreenPortLike | null = null;
    private ensuring: Promise<OffscreenPortLike> | null = null;
    private idleTimer?: ReturnType<typeof setTimeout>;
    private seq = 0;

    private queue: QueuedInfer[] = [];
    private activeInfer = false;
    private pendingRpc: PendingRpc | null = null;
    private activeDownload: ActiveDownload | null = null;

    constructor(options: TinyTranslateHostOptions = {}) {
        this.store = options.store ?? packStore;
        this.bridge = options.bridge ?? createChromeOffscreenBridge();
        this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
        this.cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    }

    private nextId(prefix: string): string {
        return `${prefix}-${++this.seq}`;
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = undefined;
        }
    }

    private scheduleIdleClose(): void {
        this.clearIdleTimer();
        if (this.activeInfer || this.queue.length > 0 || this.activeDownload || !this.port) return;
        this.idleTimer = setTimeout(() => {
            if (this.activeInfer || this.queue.length > 0 || this.activeDownload) return;
            void this.closeOffscreen();
        }, this.idleMs);
    }

    private resetPort(reason: Error): void {
        const port = this.port;
        this.port = null;
        this.clearIdleTimer();

        if (this.pendingRpc) {
            const rpc = this.pendingRpc;
            this.pendingRpc = null;
            if (rpc.graceTimer) clearTimeout(rpc.graceTimer);
            rpc.reject(reason);
        }
        if (this.activeDownload) {
            const dl = this.activeDownload;
            this.activeDownload = null;
            dl.reject(reason);
        }
        if (port) {
            try { port.disconnect(); } catch { /* ignore */ }
        }
    }

    private handlePortEvent(event: OffscreenEvent): void {
        switch (event.type) {
            case 'done': {
                if (this.pendingRpc?.id !== event.id) return;
                const rpc = this.pendingRpc;
                this.pendingRpc = null;
                if (rpc.graceTimer) clearTimeout(rpc.graceTimer);
                rpc.resolve(event.text);
                return;
            }
            case 'cancelled': {
                if (this.pendingRpc?.id !== event.id) return;
                const rpc = this.pendingRpc;
                this.pendingRpc = null;
                if (rpc.graceTimer) clearTimeout(rpc.graceTimer);
                const err = new Error('翻译已取消');
                err.name = 'AbortError';
                rpc.reject(err);
                return;
            }
            case 'error': {
                if (this.pendingRpc?.id !== event.id) return;
                const rpc = this.pendingRpc;
                this.pendingRpc = null;
                if (rpc.graceTimer) clearTimeout(rpc.graceTimer);
                rpc.reject(new Error(event.error));
                return;
            }
            case 'downloadProgress': {
                if (this.activeDownload?.id !== event.id) return;
                const dl = this.activeDownload;
                const pct = event.overallTotal > 0
                    ? Math.min(100, Math.round((event.overallLoaded / event.overallTotal) * 100))
                    : 0;
                const status: LocalModelStatus = {
                    availability: 'downloading',
                    progress: pct,
                    message: `${phaseLabel(event.phase)} ${event.file}（${event.fileIndex}/${event.fileCount}）…`,
                    detail: `${formatBytesMiB(event.overallLoaded)} / ${formatBytesMiB(event.overallTotal)}`,
                };
                dl.status = status;
                for (const listener of dl.listeners) listener(status);
                return;
            }
            case 'downloadDone': {
                if (this.activeDownload?.id !== event.id) return;
                const dl = this.activeDownload;
                this.activeDownload = null;
                dl.resolve();
                this.scheduleIdleClose();
                return;
            }
            case 'downloadError': {
                if (this.activeDownload?.id !== event.id) return;
                const dl = this.activeDownload;
                this.activeDownload = null;
                dl.reject(new Error(event.error));
                this.scheduleIdleClose();
                return;
            }
            case 'released':
                return;
        }
    }

    private async ensureOffscreen(): Promise<OffscreenPortLike> {
        if (this.port) return this.port;
        if (this.ensuring) return this.ensuring;

        const promise = (async () => {
            const exists = await this.bridge.hasDocument();
            if (!exists) {
                try {
                    await this.bridge.createDocument();
                } catch (error) {
                    // 防御并发竞争导致的“已存在”异常
                    if (!(await this.bridge.hasDocument())) throw error;
                }
            }
            const port = this.bridge.connect();
            port.onMessage.addListener((event) => this.handlePortEvent(event));
            port.onDisconnect.addListener(() => {
                if (this.port === port) {
                    this.resetPort(new Error('TinyTranslate Offscreen 连接已断开'));
                }
            });
            this.port = port;
            return port;
        })();

        this.ensuring = promise;
        try {
            return await promise;
        } finally {
            if (this.ensuring === promise) this.ensuring = null;
        }
    }

    async closeOffscreen(): Promise<void> {
        this.clearIdleTimer();
        const port = this.port;
        if (port) {
            try { port.postMessage({ type: 'release' }); } catch { /* ignore */ }
        }
        this.resetPort(new Error('TinyTranslate 本地引擎已关闭'));
        await this.bridge.closeDocument();
    }

    private enqueueInfer(req: InferRequest): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            if (req.signal.aborted) {
                reject(req.signal.reason ?? new Error('翻译已取消'));
                return;
            }
            const job: QueuedInfer = {
                req,
                order: requestOrder(req.priority ?? 'visible'),
                resolve,
                reject,
                cancel() {
                    const idx = queueRef.indexOf(job);
                    if (idx >= 0) {
                        queueRef.splice(idx, 1);
                        reject(req.signal.reason ?? new Error('翻译已取消'));
                    }
                },
            };
            const queueRef = this.queue;
            req.signal.addEventListener('abort', job.cancel, { once: true });

            const insertAt = this.queue.findIndex(item => item.order > job.order);
            if (insertAt < 0) this.queue.push(job);
            else this.queue.splice(insertAt, 0, job);

            this.drainQueue();
        });
    }

    private drainQueue(): void {
        if (this.activeInfer || this.queue.length === 0) return;
        const job = this.queue.shift()!;
        job.req.signal.removeEventListener('abort', job.cancel);

        this.activeInfer = true;
        this.clearIdleTimer();
        void this.executeInfer(job.req)
            .then(job.resolve, job.reject)
            .finally(() => {
                this.activeInfer = false;
                if (this.queue.length > 0) this.drainQueue();
                else this.scheduleIdleClose();
            });
    }

    private async executeInfer(req: InferRequest): Promise<string> {
        req.signal.throwIfAborted();
        req.check?.();

        const port = await this.ensureOffscreen();
        req.signal.throwIfAborted();
        req.check?.();

        const id = this.nextId('tr');
        return new Promise<string>((resolve, reject) => {
            let settled = false;
            let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
            let abortReason: unknown;

            const cleanup = () => {
                if (timeoutTimer) clearTimeout(timeoutTimer);
                req.signal.removeEventListener('abort', onAbort);
                if (this.pendingRpc?.id === id) {
                    if (this.pendingRpc.graceTimer) clearTimeout(this.pendingRpc.graceTimer);
                    this.pendingRpc = null;
                }
            };

            const finishResolve = (value: string) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(value);
            };

            const finishReject = (error: unknown) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(error);
            };

            const triggerCancel = (reason: unknown) => {
                if (settled) return;
                abortReason = reason;
                try {
                    port.postMessage({ type: 'cancel', id });
                } catch {
                    finishReject(reason);
                    return;
                }
                if (this.pendingRpc?.id === id && !this.pendingRpc.graceTimer) {
                    this.pendingRpc.graceTimer = setTimeout(() => {
                        if (!settled && this.pendingRpc?.id === id) {
                            finishReject(abortReason ?? new Error('翻译取消超时，已重启本地引擎'));
                            void this.closeOffscreen();
                        }
                    }, this.cancelGraceMs);
                }
            };

            const onAbort = () => {
                triggerCancel(req.signal.reason ?? new Error('翻译已取消'));
            };

            this.pendingRpc = {
                id,
                resolve: finishResolve,
                reject: (err) => finishReject(abortReason ?? err),
            };
            req.signal.addEventListener('abort', onAbort, { once: true });

            if (req.timeout && req.timeout > 0) {
                timeoutTimer = setTimeout(() => {
                    triggerCancel(new Error('TinyTranslate 本地翻译请求超时'));
                }, req.timeout);
            }

            try {
                port.postMessage({
                    type: 'translate',
                    id,
                    src: req.src,
                    tgt: req.tgt,
                    text: req.text,
                    isHtml: req.isHtml,
                    beam: req.beam,
                    ctrlMask: req.ctrlMask,
                });
            } catch (error) {
                finishReject(error);
            }
        });
    }

    async translate(task: ProviderTask): Promise<string> {
        task.signal.throwIfAborted();
        task.check();

        const resolved = resolveSourceLanguage(task.origin, task.route.sources, task.route.to);
        if (resolved.skip) return task.origin;

        // 翻译期绝不静默下载模型，且缺包时零 Offscreen 冷启动直接抛出清晰中文引导错误。
        const needed = requiredPackFiles([resolved.source], task.route.to);
        const missing = await this.store.missingFiles(needed);
        if (missing.length > 0) {
            throw new Error(`TinyTranslate 本地模型尚未就绪（缺少：${missing.join('、')}），请前往设置页面下载模型`);
        }

        const beam = task.purpose === 'subtitle' ? 1 : 2;
        return translateWithMarkupProtection(task.origin, (chunk, isHtml) =>
            this.enqueueInfer({
                src: resolved.source,
                tgt: resolved.target,
                text: chunk,
                isHtml,
                beam,
                ctrlMask: resolved.ctrlMask,
                priority: task.priority,
                signal: task.signal,
                timeout: task.timeout,
                check: task.check,
            }),
        );
    }

    private settingsKey(settings: LocalModelSettings): string {
        return JSON.stringify({
            sources: [...settings.sources].sort(),
            to: settings.to,
        });
    }

    // 零 Offscreen 冷启动直接查询 IDB 或当前下载进度。
    async getStatus(settings: LocalModelSettings): Promise<LocalModelStatus> {
        if (this.activeDownload?.key === this.settingsKey(settings)) {
            return { ...this.activeDownload.status };
        }
        return this.store.getStatus(settings);
    }

    // 仅由设置页显式触发模型下载与校验写入 IDB。
    async initialize(
        settings: LocalModelSettings,
        onProgress?: (status: LocalModelStatus) => void,
    ): Promise<void> {
        const target = normalizeTinyTranslateLang(settings.to);
        if (!target) {
            throw new Error(`TinyTranslate 暂不支持目标语言「${settings.to}」`);
        }

        const key = this.settingsKey(settings);
        if (this.activeDownload) {
            if (this.activeDownload.key === key) {
                if (onProgress) {
                    this.activeDownload.listeners.add(onProgress);
                    onProgress({ ...this.activeDownload.status });
                }
                return this.activeDownload.promise;
            }
            throw new Error('另一个 TinyTranslate 模型下载任务正在进行，请等待完成');
        }

        const allPacks = requiredPacks(settings.sources, settings.to);
        const missing = new Set(await this.store.missingFiles(allPacks.map(p => p.file)));
        const toDownload: PackRequirement[] = allPacks.filter(p => missing.has(p.file));
        if (toDownload.length === 0) {
            onProgress?.(await this.store.getStatus(settings));
            return;
        }

        const id = this.nextId('dl');
        let resolvePromise!: () => void;
        let rejectPromise!: (error: unknown) => void;
        const promise = new Promise<void>((resolve, reject) => {
            resolvePromise = resolve;
            rejectPromise = reject;
        });

        const listeners = new Set<(status: LocalModelStatus) => void>();
        if (onProgress) listeners.add(onProgress);

        const initialStatus: LocalModelStatus = {
            availability: 'downloading',
            progress: 0,
            message: `正在准备下载 ${toDownload.length} 个模型文件…`,
            detail: toDownload.map(p => p.file).join('、'),
        };

        this.activeDownload = {
            key,
            id,
            status: initialStatus,
            promise,
            listeners,
            resolve: resolvePromise,
            reject: rejectPromise,
        };
        for (const listener of listeners) listener(initialStatus);

        try {
            this.clearIdleTimer();
            const port = await this.ensureOffscreen();
            port.postMessage({ type: 'download', id, packs: toDownload });
        } catch (error) {
            if (this.activeDownload?.id === id) {
                const dl = this.activeDownload;
                this.activeDownload = null;
                dl.reject(error);
            }
        }

        return promise;
    }

    async clearCache(): Promise<void> {
        if (this.activeDownload && this.port) {
            try {
                this.port.postMessage({ type: 'cancelDownload', id: this.activeDownload.id });
            } catch { /* ignore */ }
        }
        await this.closeOffscreen();
        await this.store.clearCache();
    }
}

export const tinyTranslateHost = new TinyTranslateHost();
