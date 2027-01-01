import { paceTranslate } from './paceapi';
import { decodeBeam, workerCount } from './policy';
import { compareRequestOrder, requestOrder, type RequestOrder } from '../../translate/priority';
import type { RequestBatchOrder, RequestPriority } from '../../utils/messages';
import type { ProviderTask } from '../request';
import {
    formatBytesMiB,
    normalizeTinyTranslateLang,
    requiredPackFiles,
    requiredPacks,
    resolveSourceLanguage,
} from './lang';
import {
    TINYTRANSLATE_BATCH_LIMITS,
    canJoinTinyTranslateBatch,
    prepareTinyTranslateBatch,
    prepareTinyTranslateInput,
    restoreTinyTranslateBatch,
    translateWithMarkupProtection,
    type PreparedTinyTranslateBatch,
    type TinyTranslateBatchLimits,
} from './markup';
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

interface QueuedDirectJob {
    acceleration: ProviderTask['acceleration'];
    origin: string;
    src: string;
    tgt: string;
    beam: number;
    ctrlMask: number;
    priority: RequestPriority;
    batchOrder?: RequestBatchOrder;
    order: RequestOrder;
    signal: AbortSignal;
    timeout?: number;
    check: () => void;
    resolve: (text: string) => void;
    reject: (error: unknown) => void;
    cancel: () => void;
}

interface BatchItem {
    acceleration: ProviderTask['acceleration'];
    origin: string;
    src: string;
    tgt: string;
    beam: number;
    ctrlMask: number;
    priority: RequestPriority;
    batchOrder?: RequestBatchOrder;
    order: RequestOrder;
    signal: AbortSignal;
    timeout?: number;
    check: () => void;
    resolve: (text: string) => void;
    reject: (error: unknown) => void;
    queueCancel: () => void;
    settled: boolean;
}

interface BatchGroup {
    key: string;
    limits: Required<TinyTranslateBatchLimits>;
    items: BatchItem[];
    timer?: ReturnType<typeof setTimeout>;
    timerExpired: boolean;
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
    concurrency?: number;
    idleMs?: number;
    cancelGraceMs?: number;
}

const DEFAULT_IDLE_MS = 60_000;
const DEFAULT_CANCEL_GRACE_MS = 3_000;

function isMissingPackError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error ?? '');
    return msg.includes('缺少') || msg.includes('尚未就绪') || msg.includes('.ttpack');
}

function abortReasonOf(signal: AbortSignal): unknown {
    return signal.reason ?? new Error('翻译已取消');
}

function settleItemResolve(item: BatchItem, text: string): void {
    if (item.settled) return;
    try {
        item.check();
    } catch (error) {
        item.settled = true;
        item.reject(error);
        return;
    }
    item.settled = true;
    item.resolve(text);
}

function settleItemReject(item: BatchItem, error: unknown): void {
    if (item.settled) return;
    item.settled = true;
    item.reject(error);
}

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
    private backend?: LocalModelStatus['backend'];

    private directQueue: QueuedDirectJob[] = [];
    private batchGroups = new Map<string, BatchGroup>();
    private verifiedFiles = new Set<string>();
    private verifiedEpoch = 0;
    private activeInfer = 0;
    private readonly concurrency: number;
    private readonly pending = new Map<string, PendingRpc>();
    private activeDownload: ActiveDownload | null = null;

    constructor(options: TinyTranslateHostOptions = {}) {
        this.concurrency = options.concurrency ?? workerCount();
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

    private hasPendingWork(): boolean {
        if (this.directQueue.length > 0) return true;
        for (const group of this.batchGroups.values()) {
            if (group.items.length > 0) return true;
        }
        return false;
    }

    private clearGroupTimer(group: BatchGroup): void {
        if (group.timer) {
            clearTimeout(group.timer);
            group.timer = undefined;
        }
    }

    private scheduleIdleClose(): void {
        this.clearIdleTimer();
        if (this.activeInfer || this.hasPendingWork() || this.activeDownload || !this.port) return;
        this.idleTimer = setTimeout(() => {
            if (this.activeInfer || this.hasPendingWork() || this.activeDownload) return;
            void this.closeOffscreen();
        }, this.idleMs);
    }

    private resetPort(reason: Error): void {
        const port = this.port;
        this.port = null;
        this.clearIdleTimer();

        for (const rpc of this.pending.values()) {
            rpc.reject(reason);
        }
        this.pending.clear();
        if (this.activeDownload) {
            const dl = this.activeDownload;
            this.activeDownload = null;
            dl.reject(reason);
        }
        if (port) {
            try { port.disconnect(); } catch { /* ignore */ }
        }
    }

    private clearRpc(id: string): void {
        const rpc = this.pending.get(id);
        if (rpc?.graceTimer) clearTimeout(rpc.graceTimer);
        this.pending.delete(id);
    }

    private handlePortEvent(event: OffscreenEvent): void {
        switch (event.type) {
            case 'done':
            case 'cancelled':
            case 'error': {
                const rpc = this.pending.get(event.id);
                if (!rpc) return;
                if (event.type === 'done') {
                    this.backend = event.backend;
                    rpc.resolve(event.text);
                } else if (event.type === 'cancelled') {
                    rpc.reject(new DOMException('翻译已取消', 'AbortError'));
                } else {
                    if (isMissingPackError(event.error)) this.invalidateVerifiedFiles();
                    rpc.reject(new Error(event.error));
                }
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

    private invalidateVerifiedFiles(): void {
        this.verifiedEpoch++;
        this.verifiedFiles.clear();
    }

    private async ensurePackFiles(needed: string[]): Promise<void> {
        const unverified = needed.filter(file => !this.verifiedFiles.has(file));
        if (unverified.length === 0) return;

        const epoch = this.verifiedEpoch;
        const missing = await this.store.missingFiles(unverified);
        if (missing.length > 0) {
            this.invalidateVerifiedFiles();
            throw new Error(`TinyTranslate 本地模型尚未就绪（缺少：${missing.join('、')}），请前往设置页面下载模型`);
        }
        if (epoch !== this.verifiedEpoch) return;
        for (const file of unverified) {
            this.verifiedFiles.add(file);
        }
    }

    private isGroupFull(group: BatchGroup): boolean {
        const { items, limits } = group;
        if (items.length === 0) return false;
        if (items.length >= limits.maxSegments) return true;
        const wholePlan = prepareTinyTranslateBatch(
            items.map(item => item.origin),
            limits,
        );
        // 有 >=2 段且整组已放不下时，说明前缀已达字符数或槽位上限，应立即 flush 前缀
        if (!wholePlan) return items.length >= 2;
        return wholePlan.text.length >= limits.maxChars - 1;
    }

    private takeReadyBatch(group: BatchGroup): { items: BatchItem[]; plan: PreparedTinyTranslateBatch | null } | null {
        const candidates = group.items;
        if (candidates.length === 0) return null;

        let count = 1;
        let bestPlan = prepareTinyTranslateBatch([candidates[0].origin], group.limits);
        if (!bestPlan) {
            return { items: [candidates.shift()!], plan: null };
        }
        while (count < candidates.length && count < group.limits.maxSegments) {
            const nextPlan = prepareTinyTranslateBatch(
                candidates.slice(0, count + 1).map(c => c.origin),
                group.limits,
            );
            if (!nextPlan) break;
            bestPlan = nextPlan;
            count++;
        }
        return { items: candidates.splice(0, count), plan: bestPlan };
    }

    private enqueueDirectJob(jobInit: Omit<QueuedDirectJob, 'order' | 'resolve' | 'reject' | 'cancel'>): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            if (jobInit.signal.aborted) {
                reject(abortReasonOf(jobInit.signal));
                return;
            }
            const queueRef = this.directQueue;
            const job: QueuedDirectJob = {
                ...jobInit,
                order: requestOrder(jobInit.priority, jobInit.batchOrder),
                resolve,
                reject,
                cancel() {
                    const idx = queueRef.indexOf(job);
                    if (idx >= 0) {
                        queueRef.splice(idx, 1);
                        reject(abortReasonOf(job.signal));
                    }
                },
            };
            job.signal.addEventListener('abort', job.cancel, { once: true });

            const insertAt = this.directQueue.findIndex(item => compareRequestOrder(item.order, job.order) > 0);
            if (insertAt < 0) this.directQueue.push(job);
            else this.directQueue.splice(insertAt, 0, job);

            this.drainQueue(false);
        });
    }

    private enqueueBatchItem(
        groupKey: string,
        limits: Required<TinyTranslateBatchLimits>,
        init: Omit<BatchItem, 'order' | 'resolve' | 'reject' | 'queueCancel' | 'settled'>,
    ): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            if (init.signal.aborted) {
                reject(abortReasonOf(init.signal));
                return;
            }
            let group = this.batchGroups.get(groupKey);
            if (!group) {
                group = { key: groupKey, limits, items: [], timerExpired: false };
                this.batchGroups.set(groupKey, group);
            }
            const groupRef = group;
            const item: BatchItem = {
                ...init,
                order: requestOrder(init.priority, init.batchOrder),
                resolve,
                reject,
                settled: false,
                queueCancel: () => {
                    const idx = groupRef.items.indexOf(item);
                    if (idx >= 0) {
                        groupRef.items.splice(idx, 1);
                        if (groupRef.items.length === 0) {
                            this.clearGroupTimer(groupRef);
                            this.batchGroups.delete(groupKey);
                        }
                        settleItemReject(item, abortReasonOf(item.signal));
                    }
                },
            };
            item.signal.addEventListener('abort', item.queueCancel, { once: true });
            const insertAt = group.items.findIndex(existing => compareRequestOrder(existing.order, item.order) > 0);
            if (insertAt < 0) group.items.push(item);
            else group.items.splice(insertAt, 0, item);

            this.drainQueue(false);
        });
    }

    private drainQueue(flushBacklog: boolean): void {
        if (this.activeInfer >= this.concurrency) return;

        // 清理空组并选出当前就绪且 order 最小的批组
        let bestGroup: BatchGroup | null = null;
        for (const [key, group] of this.batchGroups) {
            if (group.items.length === 0) {
                this.clearGroupTimer(group);
                this.batchGroups.delete(key);
                continue;
            }
            const ready = flushBacklog || group.timerExpired || this.isGroupFull(group);
            if (!ready) continue;
            if (!bestGroup || compareRequestOrder(group.items[0].order, bestGroup.items[0].order) < 0) {
                bestGroup = group;
            }
        }

        const nextDirect = this.directQueue[0] ?? null;

        if (nextDirect && (!bestGroup || compareRequestOrder(nextDirect.order, bestGroup.items[0].order) <= 0)) {
            this.directQueue.shift();
            nextDirect.signal.removeEventListener('abort', nextDirect.cancel);

            this.activeInfer++;
            this.clearIdleTimer();
            void this.runDirectJob(nextDirect).finally(() => {
                this.activeInfer--;
                if (this.hasPendingWork()) this.drainQueue(true);
                else this.scheduleIdleClose();
            });
            this.drainQueue(flushBacklog);
            return;
        }

        if (bestGroup) {
            this.clearGroupTimer(bestGroup);
            bestGroup.timerExpired = false;
            const picked = this.takeReadyBatch(bestGroup);
            if (bestGroup.items.length === 0) {
                this.batchGroups.delete(bestGroup.key);
            }
            if (!picked) {
                this.drainQueue(flushBacklog);
                return;
            }
            for (const item of picked.items) {
                item.signal.removeEventListener('abort', item.queueCancel);
            }

            this.activeInfer++;
            this.clearIdleTimer();
            void this.runBatchWithFallback(picked.items, picked.plan, bestGroup.limits).finally(() => {
                this.activeInfer--;
                if (this.hasPendingWork()) this.drainQueue(true);
                else this.scheduleIdleClose();
            });
            this.drainQueue(flushBacklog);
            return;
        }

        // 无立即可发任务：为所有非空且尚未开启聚合窗的组启动 delayMs 聚合定时器
        for (const group of this.batchGroups.values()) {
            if (group.items.length === 0 || group.timer || group.timerExpired) continue;
            group.timer = setTimeout(() => {
                group.timer = undefined;
                group.timerExpired = true;
                this.drainQueue(false);
            }, group.limits.delayMs);
        }
    }

    private async runDirectJob(job: QueuedDirectJob): Promise<void> {
        try {
            const result = await translateWithMarkupProtection(job.origin, (chunk, isHtml) =>
                this.executeInfer({
                    src: job.src,
                    tgt: job.tgt,
                    text: chunk,
                    isHtml,
                    beam: job.beam,
                    ctrlMask: job.ctrlMask,
                    priority: job.priority,
                    signal: job.signal,
                    timeout: job.timeout,
                    check: job.check,
                    acceleration: job.acceleration,
                }),
            );
            job.check();
            job.resolve(result);
        } catch (error) {
            job.reject(error);
        }
    }

    private async runSingleItem(item: BatchItem): Promise<void> {
        if (item.settled) return;
        if (item.signal.aborted) {
            settleItemReject(item, abortReasonOf(item.signal));
            return;
        }
        try {
            item.check();
            const result = await translateWithMarkupProtection(item.origin, (chunk, isHtml) =>
                this.executeInfer({
                    src: item.src,
                    tgt: item.tgt,
                    text: chunk,
                    isHtml,
                    beam: item.beam,
                    ctrlMask: item.ctrlMask,
                    priority: item.priority,
                    signal: item.signal,
                    timeout: item.timeout,
                    check: item.check,
                    acceleration: item.acceleration,
                }),
            );
            settleItemResolve(item, result);
        } catch (error) {
            settleItemReject(item, error);
        }
    }

    private filterAliveItems(items: BatchItem[]): BatchItem[] {
        const alive: BatchItem[] = [];
        for (const item of items) {
            if (item.settled) continue;
            if (item.signal.aborted) {
                settleItemReject(item, abortReasonOf(item.signal));
                continue;
            }
            try {
                item.check();
                alive.push(item);
            } catch (error) {
                settleItemReject(item, error);
            }
        }
        return alive;
    }

    private async executeBatchRpc(
        items: BatchItem[],
        plan: PreparedTinyTranslateBatch,
    ): Promise<{ status: 'done'; text: string; items: BatchItem[]; plan: PreparedTinyTranslateBatch } | { status: 'handled' }> {
        let port: OffscreenPortLike;
        try {
            port = await this.ensureOffscreen();
        } catch (error) {
            for (const item of items) settleItemReject(item, error);
            return { status: 'handled' };
        }

        // ensureOffscreen 异步等待期间若已有部分/全部取消，先剔除已取消项避免无效计算
        const alive = this.filterAliveItems(items);
        if (alive.length === 0) return { status: 'handled' };
        if (alive.length === 1) {
            await this.runSingleItem(alive[0]);
            return { status: 'handled' };
        }
        if (alive.length !== items.length) {
            // 仍有多项存活，按存活项重打包后再发，并将新 items/plan 一并返回给调用方拆回
            const repacked = prepareTinyTranslateBatch(alive.map(a => a.origin), {
                maxSegments: alive.length,
                maxChars: Number.POSITIVE_INFINITY,
                maxItemChars: Number.POSITIVE_INFINITY,
            });
            if (!repacked) {
                for (const item of alive) await this.runSingleItem(item);
                return { status: 'handled' };
            }
            return this.sendBatchRpc(port, alive, repacked);
        }

        return this.sendBatchRpc(port, items, plan);
    }

    private sendBatchRpc(
        port: OffscreenPortLike,
        items: BatchItem[],
        plan: PreparedTinyTranslateBatch,
    ): Promise<{ status: 'done'; text: string; items: BatchItem[]; plan: PreparedTinyTranslateBatch } | { status: 'handled' }> {
        const id = this.nextId('tr');
        const first = items[0];

        return new Promise((resolve) => {
            let rpcSettled = false;
            let remaining = items.length;
            let cancelSent = false;
            const timeoutTimers: Array<ReturnType<typeof setTimeout> | undefined> = new Array(items.length);
            const abortListeners: Array<() => void> = new Array(items.length);

            const cleanupItem = (idx: number) => {
                if (timeoutTimers[idx]) {
                    clearTimeout(timeoutTimers[idx]);
                    timeoutTimers[idx] = undefined;
                }
                items[idx].signal.removeEventListener('abort', abortListeners[idx]);
            };

            const cleanupAll = () => {
                for (let i = 0; i < items.length; i++) cleanupItem(i);
                this.clearRpc(id);
            };

            const finishDone = (text: string) => {
                if (rpcSettled) return;
                rpcSettled = true;
                cleanupAll();
                if (remaining === 0) {
                    resolve({ status: 'handled' });
                } else {
                    resolve({ status: 'done', text, items, plan });
                }
            };

            const finishFailAll = (error: unknown) => {
                if (rpcSettled) return;
                rpcSettled = true;
                cleanupAll();
                for (const item of items) settleItemReject(item, error);
                resolve({ status: 'handled' });
            };

            const handleItemCancel = (idx: number, reason: unknown) => {
                const item = items[idx];
                if (item.settled || rpcSettled) return;
                cleanupItem(idx);
                settleItemReject(item, reason);
                remaining--;

                // 精确取消隔离：仅当本批所有项均已取消时才向 Offscreen 发送 cancel
                if (remaining > 0 || cancelSent) return;
                cancelSent = true;
                try {
                    port.postMessage({ type: 'cancel', id });
                } catch {
                    finishFailAll(reason);
                    return;
                }
                const rpc = this.pending.get(id);
                if (rpc && !rpc.graceTimer) {
                    rpc.graceTimer = setTimeout(() => {
                        if (!rpcSettled && this.pending.has(id)) {
                            finishFailAll(reason);
                            if (!this.pending.size && !this.activeDownload) void this.closeOffscreen();
                        }
                    }, this.cancelGraceMs);
                }
            };

            this.pending.set(id, {
                id,
                resolve: finishDone,
                reject: finishFailAll,
            });

            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                const listener = () => handleItemCancel(i, abortReasonOf(item.signal));
                abortListeners[i] = listener;
                item.signal.addEventListener('abort', listener, { once: true });
                if (item.timeout && item.timeout > 0) {
                    timeoutTimers[i] = setTimeout(() => {
                        handleItemCancel(i, new Error('TinyTranslate 本地翻译请求超时'));
                    }, item.timeout);
                }
            }

            try {
                port.postMessage({
                    type: 'translate',
                    id,
                    webGpu: first.acceleration?.webGpu,
                    src: first.src,
                    tgt: first.tgt,
                    text: plan.text,
                    isHtml: plan.isHtml,
                    beam: first.beam,
                    ctrlMask: first.ctrlMask,
                });
            } catch (error) {
                finishFailAll(error);
            }
        });
    }

    private async runHalfBatch(items: BatchItem[], limits: Required<TinyTranslateBatchLimits>): Promise<void> {
        const alive = this.filterAliveItems(items);
        if (alive.length === 0) return;
        if (alive.length === 1) {
            await this.runSingleItem(alive[0]);
            return;
        }
        const halfPlan = prepareTinyTranslateBatch(alive.map(item => item.origin), limits);
        if (!halfPlan) {
            for (const item of alive) await this.runSingleItem(item);
            return;
        }
        const res = await this.executeBatchRpc(alive, halfPlan);
        if (res.status !== 'done') return;

        const restored = restoreTinyTranslateBatch(res.text, res.plan);
        if (restored !== null) {
            for (let i = 0; i < res.items.length; i++) {
                settleItemResolve(res.items[i], restored[i]);
            }
            return;
        }
        // 二分后仍拆回失败，逐段降级走单段保护翻译
        for (const item of this.filterAliveItems(res.items)) {
            await this.runSingleItem(item);
        }
    }

    private async runBatchWithFallback(
        items: BatchItem[],
        plan: PreparedTinyTranslateBatch | null,
        limits: Required<TinyTranslateBatchLimits>,
    ): Promise<void> {
        if (items.length === 1 || !plan) {
            for (const item of items) await this.runSingleItem(item);
            return;
        }

        const alive = this.filterAliveItems(items);
        if (alive.length === 0) return;
        if (alive.length === 1) {
            await this.runSingleItem(alive[0]);
            return;
        }

        const activePlan = alive.length === items.length
            ? plan
            : prepareTinyTranslateBatch(alive.map(item => item.origin), limits);
        if (!activePlan) {
            for (const item of alive) await this.runSingleItem(item);
            return;
        }

        const first = alive[0];
        const api = first.acceleration?.pace;
        if (api) {
            // 原生端按段返回，继续复用浏览器端的行数、锚点和空白校验。
            const controller = new AbortController();
            const listeners = alive.map(item => {
                const cancel = () => {
                    settleItemReject(item, abortReasonOf(item.signal));
                    if (alive.every(a => a.settled)) controller.abort();
                };
                item.signal.addEventListener('abort', cancel, { once: true });
                return cancel;
            });
            const translated = await paceTranslate(api, first, activePlan.text.split('\n'), activePlan.isHtml, controller.signal);
            alive.forEach((item, i) => item.signal.removeEventListener('abort', listeners[i]));
            const restored = translated && restoreTinyTranslateBatch(translated.join('\n'), activePlan);
            if (restored) {
                this.backend = 'paceapi';
                alive.forEach((item, i) => settleItemResolve(item, restored[i]));
                return;
            }
            const remaining = this.filterAliveItems(alive);
            if (!remaining.length) return;
            try {
                await this.ensurePackFiles(requiredPackFiles([first.src], first.tgt));
            } catch (error) {
                for (const item of remaining) settleItemReject(item, error);
                return;
            }
            for (const item of remaining) item.acceleration = { pace: undefined, webGpu: !!first.acceleration?.webGpu };
        }
        const res = await this.executeBatchRpc(alive, activePlan);
        if (res.status !== 'done') return;

        const restored = restoreTinyTranslateBatch(res.text, res.plan);
        if (restored !== null) {
            for (let i = 0; i < res.items.length; i++) {
                settleItemResolve(res.items[i], restored[i]);
            }
            return;
        }

        // 拆回失败精准降级：批长 >= 4 先二分拆成两批重试；<= 3 直接逐段单译
        const remaining = this.filterAliveItems(res.items);
        if (remaining.length >= 4) {
            const mid = Math.floor(remaining.length / 2);
            await this.runHalfBatch(remaining.slice(0, mid), limits);
            await this.runHalfBatch(remaining.slice(mid), limits);
            return;
        }
        for (const item of remaining) {
            await this.runSingleItem(item);
        }
    }

    private async executeInfer(req: InferRequest & Pick<BatchItem, 'acceleration'>): Promise<string> {
        req.signal.throwIfAborted();
        req.check?.();

        if (req.acceleration?.pace) {
            const result = await paceTranslate(req.acceleration.pace, req, req.text, req.isHtml, req.signal);
            req.signal.throwIfAborted();
            req.check?.();
            if (result) {
                this.backend = 'paceapi';
                return result[0];
            }
            await this.ensurePackFiles(requiredPackFiles([req.src], req.tgt));
        }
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
                this.clearRpc(id);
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
                const rpc = this.pending.get(id);
                if (rpc && !rpc.graceTimer) {
                    rpc.graceTimer = setTimeout(() => {
                        if (!settled && this.pending.has(id)) {
                            finishReject(abortReason ?? new Error('翻译取消超时，已重启本地引擎'));
                            if (!this.pending.size && !this.activeDownload) void this.closeOffscreen();
                        }
                    }, this.cancelGraceMs);
                }
            };

            const onAbort = () => {
                triggerCancel(req.signal.reason ?? new Error('翻译已取消'));
            };

            this.pending.set(id, {
                id,
                resolve: finishResolve,
                reject: (err) => finishReject(abortReason ?? err),
            });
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
                    webGpu: req.acceleration?.webGpu,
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

        // 翻译期绝不静默下载模型；已校验文件命中内存缓存 0ms 跳过 IDB，缺包时零 Offscreen 冷启动直接报错。
        if (!task.acceleration?.pace) await this.ensurePackFiles(requiredPackFiles([resolved.source], task.route.to));

        const limits = task.purpose === 'subtitle'
            ? TINYTRANSLATE_BATCH_LIMITS.subtitle
            : TINYTRANSLATE_BATCH_LIMITS.page;
        const beam = decodeBeam(task.origin, task.purpose, task.priority);
        const acceleration = task.acceleration?.webGpu && (beam !== 1 || task.origin.length > 520 ||
            prepareTinyTranslateInput(task.origin).mode === 'segmented')
            ? { ...task.acceleration, webGpu: false } : task.acceleration;
        const bypassBatch =
            task.purpose === 'test' ||
            task.purpose === 'input' ||
            task.priority === 'interactive' ||
            task.priority === 'current' ||
            task.origin.length > limits.maxItemChars ||
            task.origin.includes('\n') ||
            !canJoinTinyTranslateBatch(task.origin, limits.maxItemChars) ||
            prepareTinyTranslateBatch([task.origin], limits) === null;

        if (bypassBatch) {
            return this.enqueueDirectJob({
                acceleration,
                origin: task.origin,
                src: resolved.source,
                tgt: resolved.target,
                beam,
                ctrlMask: resolved.ctrlMask,
                priority: task.priority,
                batchOrder: task.batchOrder,
                signal: task.signal,
                timeout: task.timeout,
                check: task.check,
            });
        }

        const groupKey = JSON.stringify([
            task.batchKey,
            resolved.source,
            resolved.target,
            resolved.ctrlMask,
            beam,
            task.priority,
        ]);
        return this.enqueueBatchItem(groupKey, limits, {
            acceleration,
            origin: task.origin,
            src: resolved.source,
            tgt: resolved.target,
            beam,
            ctrlMask: resolved.ctrlMask,
            priority: task.priority,
            batchOrder: task.batchOrder,
            signal: task.signal,
            timeout: task.timeout,
            check: task.check,
        });
    }

    // 仅在显式选用本地服务且模型齐备时预热。失败不阻塞实际翻译。
    async warmup(settings: LocalModelSettings): Promise<void> {
        const epoch = this.verifiedEpoch;
        if (this.activeDownload || this.activeInfer || this.hasPendingWork()) return;
        const files = requiredPacks(settings.sources, settings.to).map(pack => pack.file);
        if (!files.length || (await this.store.missingFiles(files)).length || epoch !== this.verifiedEpoch) return;
        const port = await this.ensureOffscreen();
        if (epoch === this.verifiedEpoch) {
            const src = normalizeTinyTranslateLang(settings.sources[0] || 'en');
            const tgt = normalizeTinyTranslateLang(settings.to);
            port.postMessage(src && tgt && src.code !== tgt.code ? { type: 'warmup', src: src.code, tgt: tgt.code } : { type: 'warmup' });
        }
        this.scheduleIdleClose();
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
        const status = await this.store.getStatus(settings);
        const backend = this.backend;
        if (!backend) return status;
        const labels = {
            paceapi: '本机 SiliconPace', webgpu: 'WebGPU（实验）',
            'wasm-mt': 'WASM 多线程', 'wasm-pool': 'WASM 并行池', 'wasm-single': 'WASM 单线程',
        };
        return { ...status, backend, backendLabel: labels[backend] };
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

        this.invalidateVerifiedFiles();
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
        this.backend = undefined;
        this.invalidateVerifiedFiles();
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
