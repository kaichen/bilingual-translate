/// <reference types="vite/client" />
import TinyTranslateWorker from './worker?worker';
import { packStore } from '../providers/tinytranslate/store';
import {
    TINYTRANSLATE_PORT_NAME,
    type OffscreenCommand,
    type OffscreenEvent,
    type PackRequirement,
} from '../providers/tinytranslate/types';
import { workerCount } from '../providers/tinytranslate/policy';
import { InferenceRouter } from './router';
import { WorkerPool } from './pool';

const mode = import.meta.env.VITE_TINYTRANSLATE_BACKEND;
const size = mode === 'single' ? 1 : workerCount();
const threads = mode === 'mt' && globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function' ? size : 1;

let activeDownload: { id: string; controller: AbortController } | null = null;

function safePost(port: chrome.runtime.Port, event: OffscreenEvent): void {
    try {
        port.postMessage(event);
    } catch {
        // Port 已断开时忽略回推异常。
    }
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
    const pool = new WorkerPool(() => new TinyTranslateWorker(), size, threads);
    const router = new InferenceRouter(pool);
    port.onMessage.addListener((cmd: OffscreenCommand) => {
        if (!cmd || typeof cmd !== 'object') return;
        switch (cmd.type) {
            case 'translate':
                void router.run(cmd).then(event => {
                    if (event) safePost(port, event);
                }, error => safePost(port, { type: 'error', id: cmd.id, error: String(error) }));
                break;
            case 'warmup':
                void pool.run(cmd).catch(() => {});
                break;
            case 'cancel':
                router.cancel(cmd.id);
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
                router.dispose();
                safePost(port, { type: 'released' });
                if (typeof window !== 'undefined' && typeof window.close === 'function') {
                    window.close();
                }
                break;
        }
    });

    port.onDisconnect.addListener(() => {
        router.dispose();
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
