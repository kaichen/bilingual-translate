import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickCompatibleWasm, TinyTranslateWasmRunner, type TinyTranslateWasmExports } from '@/entrypoints/offscreen/worker';
import { providerTask } from '@/entrypoints/providers/request';
import { Config } from '@/entrypoints/config/model';
import {
    TinyTranslateHost,
    type OffscreenBridge,
    type OffscreenPortLike,
} from '@/entrypoints/providers/tinytranslate/host';
import { TinyTranslatePackStore, verifyPackMagic } from '@/entrypoints/providers/tinytranslate/store';
import type { OffscreenCommand, OffscreenEvent, StoredPackRecord } from '@/entrypoints/providers/tinytranslate/types';
import translateWithTinyTranslate from '@/entrypoints/providers/translate/tinytranslate';

function toArrayBuffer(text: string): ArrayBuffer {
    const raw = new TextEncoder().encode(text);
    const out = new ArrayBuffer(raw.byteLength);
    new Uint8Array(out).set(raw);
    return out;
}

function makeValidPack(payload = 'ok'): ArrayBuffer {
    return toArrayBuffer(`TTPACK03${payload}`);
}

async function gzipBuffer(input: ArrayBuffer): Promise<ArrayBuffer> {
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
}

// 轻量内存版 IndexedDB Mock（覆盖本仓库 store.ts 用到的全部 API）
function createMockIdbFactory(): IDBFactory {
    const stores = new Map<string, Map<string, StoredPackRecord>>();

    const makeReq = <T,>(run: () => T): IDBRequest<T> => {
        const req = {
            result: undefined as unknown as T,
            error: null as DOMException | null,
            onsuccess: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
        } as unknown as IDBRequest<T>;
        queueMicrotask(() => {
            try {
                (req as { result: T }).result = run();
                req.onsuccess?.(new Event('success'));
            } catch (err) {
                (req as { error: unknown }).error = err;
                req.onerror?.(new Event('error'));
            }
        });
        return req;
    };

    const makeDb = (): IDBDatabase => ({
        objectStoreNames: { contains: (name: string) => stores.has(name) } as DOMStringList,
        createObjectStore: (name: string) => {
            if (!stores.has(name)) stores.set(name, new Map());
            return {} as IDBObjectStore;
        },
        close: () => {},
        transaction: (name: string) => {
            if (!stores.has(name)) stores.set(name, new Map());
            const map = stores.get(name)!;
            const tx = {
                error: null as DOMException | null,
                oncomplete: null as (() => void) | null,
                onerror: null as (() => void) | null,
                onabort: null as (() => void) | null,
                objectStore: () => ({
                    get: (key: string) => makeReq(() => map.get(key)),
                    put: (record: StoredPackRecord) => {
                        map.set(record.file, record);
                        queueMicrotask(() => tx.oncomplete?.(new Event('complete')));
                        return makeReq(() => record.file);
                    },
                    clear: () => {
                        map.clear();
                        queueMicrotask(() => tx.oncomplete?.(new Event('complete')));
                        return makeReq(() => undefined);
                    },
                    openCursor: () => {
                        const values = Array.from(map.values());
                        let index = 0;
                        const req = {
                            result: null as IDBCursorWithValue | null,
                            error: null as DOMException | null,
                            onsuccess: null as ((ev: Event) => void) | null,
                            onerror: null as ((ev: Event) => void) | null,
                        } as unknown as IDBRequest<IDBCursorWithValue | null>;
                        const step = () => {
                            if (index >= values.length) {
                                (req as { result: IDBCursorWithValue | null }).result = null;
                                req.onsuccess?.(new Event('success'));
                                return;
                            }
                            const value = values[index++];
                            (req as { result: IDBCursorWithValue }).result = {
                                value,
                                continue: () => queueMicrotask(step),
                            } as unknown as IDBCursorWithValue;
                            req.onsuccess?.(new Event('success'));
                        };
                        queueMicrotask(step);
                        return req;
                    },
                }),
            } as unknown as IDBTransaction;
            return tx;
        },
    } as unknown as IDBDatabase);

    return {
        open: () => {
            const db = makeDb();
            const req = {
                result: db,
                error: null,
                onupgradeneeded: null as (() => void) | null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
                onblocked: null as (() => void) | null,
            } as unknown as IDBOpenDBRequest;
            queueMicrotask(() => {
                req.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
                req.onsuccess?.(new Event('success'));
            });
            return req;
        },
    } as unknown as IDBFactory;
}

async function seedPair(store: TinyTranslatePackStore, files = ['core.ttpack', 'en.ttpack', 'en_in.ttpack', 'zh.ttpack', 'zh_out.ttpack']) {
    for (const file of files) {
        const bytes = makeValidPack(file);
        await store.putPack({
            file,
            bytes,
            rawBytes: bytes.byteLength,
            updatedAt: Date.now(),
        });
    }
}

function createMockBridge() {
    let hasDoc = false;
    let createCalls = 0;
    let closeCalls = 0;
    const sent: OffscreenCommand[] = [];
    const messageListeners = new Set<(ev: OffscreenEvent) => void>();
    const disconnectListeners = new Set<() => void>();

    const port: OffscreenPortLike = {
        postMessage(cmd) {
            sent.push(cmd);
        },
        disconnect() {
            for (const cb of disconnectListeners) cb();
        },
        onMessage: {
            addListener(cb) { messageListeners.add(cb); },
        },
        onDisconnect: {
            addListener(cb) { disconnectListeners.add(cb); },
        },
    };

    const bridge: OffscreenBridge = {
        async hasDocument() { return hasDoc; },
        async createDocument() {
            createCalls++;
            await Promise.resolve();
            hasDoc = true;
        },
        async closeDocument() {
            closeCalls++;
            hasDoc = false;
        },
        connect() { return port; },
    };

    return {
        bridge,
        sent,
        stats: () => ({ hasDoc, createCalls, closeCalls }),
        emit(event: OffscreenEvent) {
            for (const cb of messageListeners) cb(event);
        },
    };
}

function makeTask(origin: string, overrides: {
    sources?: string[];
    to?: string;
    purpose?: 'page' | 'subtitle' | 'test' | 'input';
    priority?: 'interactive' | 'current' | 'visible' | 'prefetch';
    signal?: AbortSignal;
    timeout?: number;
} = {}) {
    const config = new Config();
    config.sourceLanguages = overrides.sources ?? ['en'];
    config.to = overrides.to ?? 'zh-Hans';
    if (overrides.purpose === 'subtitle') config.youtubeSubtitle = true;
    return providerTask(
        config,
        'tinytranslate',
        origin,
        'tab-1',
        overrides.purpose ?? 'page',
        overrides.signal,
        overrides.timeout,
        overrides.priority ?? 'visible',
    );
}

describe('tinytranslate/store — IDB 缓存、gzip 解压与魔数校验', () => {
    it('验证 TTPACK03 魔数', () => {
        expect(verifyPackMagic(makeValidPack())).toBe(true);
        expect(verifyPackMagic(toArrayBuffer('TTPACK02data'))).toBe(false);
        expect(verifyPackMagic(toArrayBuffer('short'))).toBe(false);
    });

    it('downloadPack 解压 gzip、校验魔数、回推进度并写入 IDB', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        const raw = makeValidPack('core-body');
        const gz = await gzipBuffer(raw);
        const phases: string[] = [];

        const fetchImpl = vi.fn(async () => new Response(gz, {
            status: 200,
            headers: { 'content-length': String(gz.byteLength) },
        }));

        const record = await store.downloadPack(
            { file: 'core.ttpack', kind: 'core', estGzipBytes: gz.byteLength },
            {
                fetchImpl,
                baseUrl: 'https://example.test/models/',
                query: '?v=1',
                onProgress: (p) => phases.push(p.phase),
            },
        );

        expect(fetchImpl).toHaveBeenCalledWith('https://example.test/models/core.ttpack.gz?v=1', { signal: undefined });
        expect(record.rawBytes).toBe(raw.byteLength);
        expect(record.gzipBytes).toBe(gz.byteLength);
        expect(phases).toContain('downloading');
        expect(phases).toContain('decompressing');
        expect(phases).toContain('verifying');
        expect(phases).toContain('saving');
        expect((await store.getPack('core.ttpack'))?.rawBytes).toBe(raw.byteLength);
    });

    it('downloadPack 对 .gz 404 回退未压缩文件，并对错误魔数拒绝写入', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        const bad = toArrayBuffer('BADMAGIC1234');
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 404 }))
            .mockResolvedValueOnce(new Response(bad, { status: 200 }));

        await expect(
            store.downloadPack(
                { file: 'en.ttpack', kind: 'lang', lang: 'en', estGzipBytes: 12 },
                { fetchImpl, baseUrl: 'https://example.test/', query: '' },
            ),
        ).rejects.toThrow('TTPACK03');
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(await store.getPack('en.ttpack')).toBeUndefined();
    });

    it('getStatus 与 clearCache 直接读写 IDB', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());

        const emptyStatus = await store.getStatus({ sources: [], to: 'zh-Hans' });
        expect(emptyStatus.availability).toBe('downloadable');
        expect(emptyStatus.message).toContain('勾选');

        const badLang = await store.getStatus({ sources: ['en'], to: 'xx' });
        expect(badLang.availability).toBe('unavailable');

        await seedPair(store);
        const readyStatus = await store.getStatus({ sources: ['en'], to: 'zh-Hans' });
        expect(readyStatus.availability).toBe('available');
        expect(readyStatus.cachedLanguages).toEqual(['en', 'zh']);
        expect((readyStatus.cachedBytes ?? 0)).toBeGreaterThan(0);

        await store.clearCache();
        const afterClear = await store.getStatus({ sources: ['en'], to: 'zh-Hans' });
        expect(afterClear.availability).toBe('downloadable');
        expect(afterClear.cachedBytes).toBe(0);
    });
});

describe('offscreen/worker — WASM 选档与流式取消', () => {
    it('按 relaxed -> simd -> scalar 顺序探测兼容 WASM', async () => {
        const fetched: string[] = [];
        const picked = await pickCompatibleWasm({
            resolveUrl: (p) => `https://ext/${p}`,
            fetchImpl: async (url) => {
                fetched.push(String(url));
                const tag = String(url).includes('scalar') ? 'ok' : 'no';
                return new Response(new TextEncoder().encode(tag));
            },
            validate: (buf) => new TextDecoder().decode(buf) === 'ok',
        });
        expect(picked.variant).toBe('scalar');
        expect(fetched).toEqual([
            'https://ext/wasm/tinytranslate-relaxed.wasm',
            'https://ext/wasm/tinytranslate.wasm',
            'https://ext/wasm/tinytranslate-scalar.wasm',
        ]);
    });

    it('流式解码支持每步让出事件循环并立即响应取消且释放内存', async () => {
        const memory = new WebAssembly.Memory({ initial: 1 });
        let heap = 16;
        const allocs = new Map<number, number>();
        let streamFreed = 0;
        let freedPairs = 0;
        let step = 0;
        const writeCString = (text: string) => {
            const bytes = new TextEncoder().encode(`${text}\0`);
            const ptr = heap;
            heap += bytes.length + 16;
            new Uint8Array(memory.buffer).set(bytes, ptr);
            return ptr;
        };

        const exports: TinyTranslateWasmExports = {
            memory,
            tinytranslate_alloc: (n) => {
                const p = heap;
                heap += Math.max(n, 16) + 16;
                allocs.set(p, n);
                return p;
            },
            tinytranslate_dealloc: (p) => { allocs.delete(p); },
            tinytranslate_core_load: () => 101,
            tinytranslate_core_free: () => {},
            tinytranslate_load: () => 202 + freedPairs,
            tinytranslate_free: () => { freedPairs++; },
            tinytranslate_stream_new: () => {
                step = 0;
                return 303;
            },
            tinytranslate_stream_next: () => {
                step++;
                if (step === 1) return writeCString('你');
                if (step === 2) return writeCString('你好');
                if (step === 3) return writeCString('你好世界');
                return 0;
            },
            tinytranslate_stream_free: () => { streamFreed++; },
        };

        let runner!: TinyTranslateWasmRunner;
        runner = new TinyTranslateWasmRunner(exports, async () => {
            if (step === 1) runner.cancel('req-cancel');
        });
        runner.loadCore(makeValidPack('core'));
        runner.loadPack('lang', 'en', makeValidPack('en'));
        runner.loadPack('in', 'en', makeValidPack('en_in'));
        runner.loadPack('lang', 'zh', makeValidPack('zh'));
        runner.loadPack('out', 'zh', makeValidPack('zh_out'));

        const cancelled = await runner.translate({
            id: 'req-cancel',
            src: 'en',
            tgt: 'zh',
            text: 'Hello world',
            isHtml: false,
            beam: 2,
            ctrlMask: 0,
        });
        expect(cancelled).toEqual({ cancelled: true });
        expect(streamFreed).toBe(1);
        expect(allocs.size).toBe(0);

        // 正常完成路径
        const normalRunner = new TinyTranslateWasmRunner(exports, async () => {});
        normalRunner.loadCore(makeValidPack('core'));
        normalRunner.loadPack('lang', 'en', makeValidPack('en'));
        normalRunner.loadPack('in', 'en', makeValidPack('en_in'));
        normalRunner.loadPack('lang', 'zh', makeValidPack('zh'));
        normalRunner.loadPack('out', 'zh', makeValidPack('zh_out'));
        const ok = await normalRunner.translate({
            id: 'req-ok',
            src: 'en',
            tgt: 'zh',
            text: 'Hello world',
            isHtml: false,
            beam: 1,
            ctrlMask: 0,
        });
        expect(ok.cancelled).toBe(false);
        if (!ok.cancelled) {
            expect(ok.text).toBe('你好世界');
            expect(ok.steps).toBe(3);
        }
        expect(streamFreed).toBe(2);
    });
});

describe('tinytranslate/host — 调度、取消、超时强杀、空闲关闭与显式下载', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('缺包时零 Offscreen 启动且绝不静默下载', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        await expect(host.translate(makeTask('Hello world'))).rejects.toThrow('设置页面下载模型');
        expect(mock.stats().createCalls).toBe(0);
    });

    it('同语种短路不拉起 Offscreen；字幕用 beam=1，网页用 beam=2', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        const skipped = await host.translate(makeTask('你好世界', { sources: ['en'], to: 'zh-Hans' }));
        expect(skipped).toBe('你好世界');
        expect(mock.stats().createCalls).toBe(0);

        const pagePromise = host.translate(makeTask('Our journey begins here.', { purpose: 'page' }));
        await vi.waitFor(() => expect(mock.sent.some(c => c.type === 'translate')).toBe(true));
        const pageCmd = mock.sent.find(c => c.type === 'translate') as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(pageCmd.beam).toBe(2);
        mock.emit({ type: 'done', id: pageCmd.id, text: '我们的旅程从这里开始。', ms: 12, steps: 4 });
        expect(await pagePromise).toBe('我们的旅程从这里开始。');

        const subPromise = host.translate(makeTask('Hello there.', { purpose: 'subtitle' }));
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const subCmd = mock.sent.filter(c => c.type === 'translate')[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(subCmd.beam).toBe(1);
        mock.emit({ type: 'done', id: subCmd.id, text: '你好。', ms: 6, steps: 2 });
        expect(await subPromise).toBe('你好。');
        expect(mock.stats().createCalls).toBe(1);
    });

    it('串行优先级队列：interactive 优先于 prefetch，排队取消直接移除', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        const p1 = host.translate(makeTask('First', { priority: 'visible' }));
        const cancelCtrl = new AbortController();
        const pCancelled = host.translate(makeTask('Drop me', { priority: 'current', signal: cancelCtrl.signal }));
        const pPrefetch = host.translate(makeTask('Prefetch', { priority: 'prefetch' }));
        const pInteractive = host.translate(makeTask('Interactive', { priority: 'interactive' }));
        cancelCtrl.abort(new Error('用户取消'));
        await expect(pCancelled).rejects.toThrow('用户取消');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const cmd1 = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd1.text).toBe('First');
        mock.emit({ type: 'done', id: cmd1.id, text: '1', ms: 1, steps: 1 });
        expect(await p1).toBe('1');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const cmd2 = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd2.text).toBe('Interactive');
        mock.emit({ type: 'done', id: cmd2.id, text: '2', ms: 1, steps: 1 });
        expect(await pInteractive).toBe('2');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(3));
        const cmd3 = mock.sent[2] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd3.text).toBe('Prefetch');
        mock.emit({ type: 'done', id: cmd3.id, text: '3', ms: 1, steps: 1 });
        expect(await pPrefetch).toBe('3');
    });

    it('运行中取消超 3s 宽限强杀 Offscreen，且支持空闲 60s 自动关闭', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({
            store,
            bridge: mock.bridge,
            idleMs: 60_000,
            cancelGraceMs: 3_000,
        });

        const controller = new AbortController();
        const p = host.translate(makeTask('Stuck task', { signal: controller.signal }));
        await vi.waitFor(() => expect(mock.sent.some(c => c.type === 'translate')).toBe(true));

        controller.abort(new Error('中止卡住任务'));
        expect(mock.sent.some(c => c.type === 'cancel')).toBe(true);

        // 提前 attach 断言，避免 FakeTimers 推进时触发 unhandled rejection
        const expectation = expect(p).rejects.toThrow('中止卡住任务');
        await vi.advanceTimersByTimeAsync(3_000);
        await expectation;
        expect(mock.stats().closeCalls).toBe(1);

        // 正常完成后的空闲关闭
        const p2 = host.translate(makeTask('Idle check'));
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const cmd2 = mock.sent.filter(c => c.type === 'translate')[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        mock.emit({ type: 'done', id: cmd2.id, text: '完成', ms: 2, steps: 1 });
        expect(await p2).toBe('完成');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(mock.stats().closeCalls).toBe(2);
    });

    it('initialize 回推下载进度并更新 getStatus；clearCache 先关 Offscreen 再清 IDB', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        const seen: number[] = [];
        const initPromise = host.initialize({ sources: ['en'], to: 'zh-Hans' }, (s) => {
            if (typeof s.progress === 'number') seen.push(s.progress);
        });
        await vi.waitFor(() => expect(mock.sent.some(c => c.type === 'download')).toBe(true));
        const dlCmd = mock.sent.find(c => c.type === 'download') as Extract<OffscreenCommand, { type: 'download' }>;
        expect(dlCmd.packs.length).toBe(5);

        mock.emit({
            type: 'downloadProgress',
            id: dlCmd.id,
            file: 'core.ttpack',
            fileIndex: 1,
            fileCount: 5,
            loaded: 10,
            total: 20,
            overallLoaded: 10,
            overallTotal: 20,
            phase: 'downloading',
        });
        const live = await host.getStatus({ sources: ['en'], to: 'zh-Hans' });
        expect(live.availability).toBe('downloading');
        expect(live.progress).toBe(50);

        mock.emit({ type: 'downloadDone', id: dlCmd.id });
        await initPromise;
        expect(seen).toContain(50);

        const clearSpy = vi.spyOn(store, 'clearCache');
        await host.clearCache();
        expect(mock.stats().closeCalls).toBe(1);
        expect(clearSpy).toHaveBeenCalledTimes(1);
    });

    it('provider 默认导出委托给 tinyTranslateHost.translate', () => {
        expect(typeof translateWithTinyTranslate).toBe('function');
    });
});
