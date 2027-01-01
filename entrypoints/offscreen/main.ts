/// <reference types="vite/client" />
import TinyTranslateWorker from './worker?worker';
import { packStore } from '../providers/tinytranslate/store';
import {
    TINYTRANSLATE_PORT_NAME,
    type OffscreenCommand,
    type OffscreenEvent,
    type PackKind,
    type PackRequirement,
    type WorkerCommand,
    type WorkerEvent,
} from '../providers/tinytranslate/types';

const CANCEL_GRACE_MS = 3_000;

interface Waiter {
    resolve: (event: WorkerEvent) => void;
    reject: (error: Error) => void;
}

let worker: Worker | null = null;
let ready = false;
let initPromise: Promise<void> | null = null;
let coreLoaded = false;
const loadedLang = new Set<string>();
const loadedIn = new Set<string>();
const loadedOut = new Set<string>();

let initWaiter: Waiter | null = null;
let coreWaiter: Waiter | null = null;
const packWaiters = new Map<string, Waiter>();
const translateWaiters = new Map<string, Waiter>();
const cancelTimers = new Map<string, ReturnType<typeof setTimeout>>();

let activeDownload: { id: string; controller: AbortController } | null = null;

function clearLoadedState(): void {
    ready = false;
    initPromise = null;
    coreLoaded = false;
    loadedLang.clear();
    loadedIn.clear();
    loadedOut.clear();
}

function rejectAllWaiters(error: Error): void {
    for (const timer of cancelTimers.values()) clearTimeout(timer);
    cancelTimers.clear();

    initWaiter?.reject(error);
    initWaiter = null;
    coreWaiter?.reject(error);
    coreWaiter = null;
    for (const w of packWaiters.values()) w.reject(error);
    packWaiters.clear();
    for (const w of translateWaiters.values()) w.reject(error);
    translateWaiters.clear();
}

function terminateWorker(reason = 'TinyTranslate Worker 已终止'): void {
    if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        worker = null;
    }
    clearLoadedState();
    rejectAllWaiters(new Error(reason));
}

function postToWorker(cmd: WorkerCommand, transfer?: Transferable[]): void {
    if (!worker) throw new Error('TinyTranslate Worker 未启动');
    if (transfer && transfer.length > 0) {
        worker.postMessage(cmd, transfer);
    } else {
        worker.postMessage(cmd);
    }
}

function handleWorkerMessage(event: MessageEvent<WorkerEvent>): void {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'ready') {
        ready = true;
        initWaiter?.resolve(msg);
        initWaiter = null;
        return;
    }
    if (msg.type === 'coreLoaded') {
        coreLoaded = true;
        coreWaiter?.resolve(msg);
        coreWaiter = null;
        return;
    }
    if (msg.type === 'packLoaded') {
        if (msg.kind === 'lang') loadedLang.add(msg.lang);
        else if (msg.kind === 'in') loadedIn.add(msg.lang);
        else loadedOut.add(msg.lang);
        const key = `${msg.kind}:${msg.lang}`;
        packWaiters.get(key)?.resolve(msg);
        packWaiters.delete(key);
        return;
    }
    if (msg.type === 'done' || msg.type === 'cancelled') {
        const timer = cancelTimers.get(msg.id);
        if (timer) {
            clearTimeout(timer);
            cancelTimers.delete(msg.id);
        }
        translateWaiters.get(msg.id)?.resolve(msg);
        translateWaiters.delete(msg.id);
        return;
    }
    if (msg.type === 'error') {
        const err = new Error(msg.error);
        if (msg.id) {
            const timer = cancelTimers.get(msg.id);
            if (timer) {
                clearTimeout(timer);
                cancelTimers.delete(msg.id);
            }
            const waiter = translateWaiters.get(msg.id);
            if (waiter) {
                translateWaiters.delete(msg.id);
                waiter.reject(err);
                return;
            }
        }
        rejectAllWaiters(err);
    }
}

async function ensureWorkerReady(): Promise<void> {
    if (ready && worker) return;
    if (initPromise) return initPromise;

    initPromise = (async () => {
        if (!worker) {
            const instance = new TinyTranslateWorker();
            instance.onmessage = handleWorkerMessage;
            instance.onerror = (ev) => {
                terminateWorker(ev.message || 'TinyTranslate Worker 运行异常');
            };
            worker = instance;
        }
        await new Promise<WorkerEvent>((resolve, reject) => {
            initWaiter = { resolve, reject };
            postToWorker({ type: 'init' });
        });
    })();

    try {
        await initPromise;
    } catch (error) {
        terminateWorker(error instanceof Error ? error.message : String(error));
        throw error;
    }
}

async function ensureCoreLoaded(): Promise<void> {
    if (coreLoaded) return;
    const record = await packStore.getPack('core.ttpack');
    if (!record) {
        throw new Error('TinyTranslate 本地模型尚未就绪（缺少：core.ttpack），请前往设置页面下载模型');
    }
    await new Promise<WorkerEvent>((resolve, reject) => {
        coreWaiter = { resolve, reject };
        postToWorker({ type: 'loadCore', buf: record.bytes }, [record.bytes]);
    });
}

async function ensureLangPackLoaded(kind: Exclude<PackKind, 'core'>, lang: string): Promise<void> {
    const cache = kind === 'lang' ? loadedLang : kind === 'in' ? loadedIn : loadedOut;
    if (cache.has(lang)) return;

    const file = kind === 'lang' ? `${lang}.ttpack` : `${lang}_${kind}.ttpack`;
    const record = await packStore.getPack(file);
    if (!record) {
        throw new Error(`TinyTranslate 本地模型尚未就绪（缺少：${file}），请前往设置页面下载模型`);
    }
    const key = `${kind}:${lang}`;
    await new Promise<WorkerEvent>((resolve, reject) => {
        packWaiters.set(key, { resolve, reject });
        postToWorker({ type: 'loadPack', kind, lang, buf: record.bytes }, [record.bytes]);
    });
}

async function ensurePairLoaded(src: string, tgt: string): Promise<void> {
    await ensureWorkerReady();
    await ensureCoreLoaded();
    await ensureLangPackLoaded('lang', src);
    await ensureLangPackLoaded('in', src);
    await ensureLangPackLoaded('lang', tgt);
    await ensureLangPackLoaded('out', tgt);
}

function safePost(port: chrome.runtime.Port, event: OffscreenEvent): void {
    try {
        port.postMessage(event);
    } catch {
        // Port 已断开时忽略回推异常。
    }
}

async function handleTranslate(port: chrome.runtime.Port, cmd: Extract<OffscreenCommand, { type: 'translate' }>): Promise<void> {
    try {
        await ensurePairLoaded(cmd.src, cmd.tgt);
        const event = await new Promise<WorkerEvent>((resolve, reject) => {
            translateWaiters.set(cmd.id, { resolve, reject });
            postToWorker({
                type: 'translate',
                id: cmd.id,
                src: cmd.src,
                tgt: cmd.tgt,
                text: cmd.text,
                isHtml: cmd.isHtml,
                beam: cmd.beam,
                ctrlMask: cmd.ctrlMask,
            });
        });
        if (event.type === 'cancelled') {
            safePost(port, { type: 'cancelled', id: cmd.id });
        } else if (event.type === 'done') {
            safePost(port, { type: 'done', id: cmd.id, text: event.text, ms: event.ms, steps: event.steps });
        }
    } catch (error) {
        safePost(port, {
            type: 'error',
            id: cmd.id,
            error: error instanceof Error ? error.message : String(error),
        });
    }
}

function handleCancel(id: string): void {
    if (!worker || !translateWaiters.has(id)) return;
    try {
        postToWorker({ type: 'cancel', id });
    } catch {
        return;
    }
    if (cancelTimers.has(id)) return;
    const timer = setTimeout(() => {
        cancelTimers.delete(id);
        if (translateWaiters.has(id)) {
            terminateWorker('翻译已取消（Worker 响应超时，已重启）');
        }
    }, CANCEL_GRACE_MS);
    cancelTimers.set(id, timer);
}

async function handleDownload(
    port: chrome.runtime.Port,
    id: string,
    packs: PackRequirement[],
): Promise<void> {
    if (activeDownload) {
        safePost(port, { type: 'downloadError', id, error: '已有其他模型下载任务正在进行' });
        return;
    }
    const controller = new AbortController();
    activeDownload = { id, controller };

    const totals = packs.map(p => p.estGzipBytes);
    const loaded = packs.map(() => 0);

    try {
        for (let i = 0; i < packs.length; i++) {
            controller.signal.throwIfAborted();
            const req = packs[i];
            await packStore.downloadPack(req, {
                signal: controller.signal,
                onProgress(progress) {
                    loaded[i] = progress.loaded;
                    totals[i] = Math.max(totals[i], progress.total, progress.loaded);
                    const overallLoaded = loaded.reduce((sum, v) => sum + v, 0);
                    const overallTotal = totals.reduce((sum, v) => sum + v, 0);
                    safePost(port, {
                        type: 'downloadProgress',
                        id,
                        file: req.file,
                        fileIndex: i + 1,
                        fileCount: packs.length,
                        loaded: progress.loaded,
                        total: progress.total,
                        overallLoaded,
                        overallTotal,
                        phase: progress.phase,
                    });
                },
            });
            loaded[i] = totals[i];
        }
        safePost(port, { type: 'downloadDone', id });
    } catch (error) {
        safePost(port, {
            type: 'downloadError',
            id,
            error: error instanceof Error ? error.message : String(error),
        });
    } finally {
        if (activeDownload?.id === id) activeDownload = null;
    }
}

function handlePort(port: chrome.runtime.Port): void {
    port.onMessage.addListener((cmd: OffscreenCommand) => {
        if (!cmd || typeof cmd !== 'object') return;
        switch (cmd.type) {
            case 'translate':
                void handleTranslate(port, cmd);
                break;
            case 'cancel':
                handleCancel(cmd.id);
                break;
            case 'download':
                void handleDownload(port, cmd.id, cmd.packs);
                break;
            case 'cancelDownload':
                if (activeDownload?.id === cmd.id) {
                    activeDownload.controller.abort(new Error('模型下载已取消'));
                }
                break;
            case 'release':
                activeDownload?.controller.abort(new Error('本地引擎已释放'));
                terminateWorker('本地引擎已空闲释放');
                safePost(port, { type: 'released' });
                if (typeof window !== 'undefined' && typeof window.close === 'function') {
                    window.close();
                }
                break;
        }
    });

    port.onDisconnect.addListener(() => {
        if (activeDownload) {
            activeDownload.controller.abort(new Error('后台连接已断开'));
            activeDownload = null;
        }
    });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onConnect) {
    chrome.runtime.onConnect.addListener((port) => {
        if (port.name === TINYTRANSLATE_PORT_NAME) {
            handlePort(port);
        }
    });
}
