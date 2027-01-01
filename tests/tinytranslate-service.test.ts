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
    owner?: string;
    sources?: string[];
    to?: string;
    purpose?: 'page' | 'subtitle' | 'test' | 'input';
    priority?: 'interactive' | 'current' | 'visible' | 'prefetch';
    batchOrder?: { batch: number; index: number };
    signal?: AbortSignal;
    timeout?: number;
} = {}) {
    const config = new Config();
    config.sourceLanguages = overrides.sources ?? ['en'];
    config.to = overrides.to ?? 'zh-Hans';
    if (overrides.purpose === 'subtitle') config.youtubeSubtitle = true;
    if (overrides.purpose === 'input') {
        config.inputBoxTranslationTrigger = 'triple_space';
        config.inputBoxTranslationTarget = overrides.to ?? 'zh-Hans';
    }
    return providerTask(
        config,
        'tinytranslate',
        origin,
        overrides.owner ?? 'tab-1',
        overrides.purpose ?? 'page',
        overrides.signal,
        overrides.timeout,
        overrides.priority ?? 'visible',
        overrides.batchOrder,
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

    it('同语种短路不拉起 Offscreen；字幕与普通短段用 beam=1', async () => {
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
        expect(pageCmd.beam).toBe(1);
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

    it('串行优先级队列：interactive 优先于 prefetch 与等待凑批的 visible，排队取消直接移除', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ concurrency: 1, store, bridge: mock.bridge });

        const pVisible = host.translate(makeTask('Visible item', { priority: 'visible' }));
        const cancelCtrl = new AbortController();
        const pCancelled = host.translate(makeTask('Drop me', { priority: 'current', signal: cancelCtrl.signal }));
        const pPrefetch = host.translate(makeTask('Prefetch', { priority: 'prefetch' }));
        const pInteractive = host.translate(makeTask('Interactive', { priority: 'interactive' }));
        cancelCtrl.abort(new Error('用户取消'));
        await expect(pCancelled).rejects.toThrow('用户取消');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const cmd1 = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd1.text).toBe('Interactive');
        mock.emit({ type: 'done', id: cmd1.id, text: '交互译文', ms: 1, steps: 1 });
        expect(await pInteractive).toBe('交互译文');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const cmd2 = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd2.text).toBe('Visible item');
        mock.emit({ type: 'done', id: cmd2.id, text: '可见译文', ms: 1, steps: 1 });
        expect(await pVisible).toBe('可见译文');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(3));
        const cmd3 = mock.sent[2] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd3.text).toBe('Prefetch');
        mock.emit({ type: 'done', id: cmd3.id, text: '预取译文', ms: 1, steps: 1 });
        expect(await pPrefetch).toBe('预取译文');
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
        const p = host.translate(makeTask('Stuck task', { priority: 'interactive', signal: controller.signal }));
        await vi.waitFor(() => expect(mock.sent.some(c => c.type === 'translate')).toBe(true));

        controller.abort(new Error('中止卡住任务'));
        expect(mock.sent.some(c => c.type === 'cancel')).toBe(true);

        // 提前 attach 断言，避免 FakeTimers 推进时触发 unhandled rejection
        const expectation = expect(p).rejects.toThrow('中止卡住任务');
        await vi.advanceTimersByTimeAsync(3_000);
        await expectation;
        expect(mock.stats().closeCalls).toBe(1);

        // 正常完成后的空闲关闭（visible 短段需推进 15ms 聚合窗触发发送）
        const p2 = host.translate(makeTask('Idle check'));
        await vi.advanceTimersByTimeAsync(15);
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const cmd2 = mock.sent.filter(c => c.type === 'translate')[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        mock.emit({ type: 'done', id: cmd2.id, text: '完成', ms: 2, steps: 1 });
        expect(await p2).toBe('完成');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(mock.stats().closeCalls).toBe(2);
    });

    it('短段微批：网页 4 段合批(beam=1)、字幕 2 段合批(beam=1)，并遵守 maxChars=160 提前切批', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        // 网页 4 个短段凑满立即 flush，无需等待 15ms
        const pagePromises = ['Home', 'About', 'Docs', 'Login'].map(t => host.translate(makeTask(t)));
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const pageCmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(pageCmd.beam).toBe(1);
        expect(pageCmd.isHtml).toBe(false);
        expect(pageCmd.text).toBe('Home\nAbout\nDocs\nLogin');
        mock.emit({ type: 'done', id: pageCmd.id, text: '首页\n关于\n文档\n登录', ms: 10, steps: 4 });
        expect(await Promise.all(pagePromises)).toEqual(['首页', '关于', '文档', '登录']);

        // 字幕 2 段凑满立即 flush(beam=1)
        const subPromises = ['Hello', 'World'].map(t =>
            host.translate(makeTask(t, { purpose: 'subtitle' })),
        );
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const subCmd = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(subCmd.beam).toBe(1);
        expect(subCmd.text).toBe('Hello\nWorld');
        mock.emit({ type: 'done', id: subCmd.id, text: '你好\n世界', ms: 5, steps: 2 });
        expect(await Promise.all(subPromises)).toEqual(['你好', '世界']);

        // maxChars=160 边界：前 3 段 60+1+60=121<=160，加第 3 段 121+1+60=182>160 -> 立即切出前 2 段
        const a = 'a'.repeat(60);
        const b = 'b'.repeat(60);
        const c = 'c'.repeat(60);
        const pChars = [a, b, c].map(t => host.translate(makeTask(t)));
        await vi.waitFor(() => expect(mock.sent.filter(x => x.type === 'translate').length).toBe(3));
        const cmd3 = mock.sent[2] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd3.text).toBe(`${a}\n${b}`);
        mock.emit({ type: 'done', id: cmd3.id, text: '甲\n乙', ms: 5, steps: 2 });

        await vi.waitFor(() => expect(mock.sent.filter(x => x.type === 'translate').length).toBe(4));
        const cmd4 = mock.sent[3] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd4.text).toBe(c);
        mock.emit({ type: 'done', id: cmd4.id, text: '丙', ms: 5, steps: 1 });
        expect(await Promise.all(pChars)).toEqual(['甲', '乙', '丙']);
    });

    it('直通单译零延迟：test/input/interactive/current、>80 字符、含换行与尖括号均不进批', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        const cases: Array<[string, Parameters<typeof makeTask>[1], number]> = [
            ['Test line', { purpose: 'test' }, 2],
            ['Input line', { purpose: 'input' }, 2],
            ['Interactive line', { priority: 'interactive' }, 2],
            ['Current line', { priority: 'current' }, 2],
            ['x'.repeat(81), { purpose: 'page' }, 2],
            ['line1\nline2', { purpose: 'page' }, 1],
            ['a < b', { purpose: 'page' }, 1],
        ];

        for (let i = 0; i < cases.length; i++) {
            const [text, opts, beam] = cases[i];
            const promise = host.translate(makeTask(text, opts));
            // 不推进 15ms 定时器也应立即发送
            await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(i + 1));
            const cmd = mock.sent[i] as Extract<OffscreenCommand, { type: 'translate' }>;
            expect(cmd.text).toBe(text);
            expect(cmd.beam).toBe(beam);
            mock.emit({ type: 'done', id: cmd.id, text: `译:${i}`, ms: 1, steps: 1 });
            expect(await promise).toBe(`译:${i}`);
        }
    });

    it('跨 batchKey（文档/标签页）与跨优先级绝不串批', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ concurrency: 3, store, bridge: mock.bridge });

        const pTab1 = host.translate(makeTask('One', { owner: 'tab-1' }));
        const pTab2 = host.translate(makeTask('Two', { owner: 'tab-2' }));
        const pPrefetch = host.translate(makeTask('Three', { owner: 'tab-1', priority: 'prefetch' }));

        await vi.advanceTimersByTimeAsync(15);
        const commands = mock.sent.filter(c => c.type === 'translate');
        expect(commands.map(c => c.text)).toEqual(['One', 'Two', 'Three']);
        for (const i of [2, 0, 1]) {
            mock.emit({ type: 'done', id: commands[i].id, text: ['一', '二', '三'][i], ms: 1, steps: 1 });
        }
        expect(await Promise.all([pTab1, pTab2, pPrefetch])).toEqual(['一', '二', '三']);
    });

    it('预热仅在模型齐备时启动，不下载、不发推理，空闲自动释放', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });
        const settings = { sources: ['en'], to: 'zh-Hans' };
        await host.warmup(settings);
        expect(mock.stats().createCalls).toBe(0);
        await seedPair(store);
        await host.warmup(settings);
        expect(mock.sent).toEqual([{ type: 'warmup', src: 'en', tgt: 'zh' }]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(mock.stats().closeCalls).toBe(1);
    });

    it('一个 RPC 取消超时，另一个仍能在原 Port 完成', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ concurrency: 2, store, bridge: mock.bridge });
        const controller = new AbortController();
        const first = host.translate(makeTask('First', { priority: 'interactive', signal: controller.signal }));
        const second = host.translate(makeTask('Second', { purpose: 'subtitle', priority: 'current' }));
        await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
        const cmd = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd.beam).toBe(2);
        const rejected = expect(first).rejects.toThrow('取消第一项');
        controller.abort(new Error('取消第一项'));
        await vi.advanceTimersByTimeAsync(3000);
        await rejected;
        expect(mock.stats().closeCalls).toBe(0);
        mock.emit({ type: 'done', id: cmd.id, text: '第二项', ms: 1, steps: 1 });
        expect(await second).toBe('第二项');
    });

    it('精确取消隔离：排队或推理中单条取消不中断兄弟段，全批取消才中止 Worker', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        // 1) 待发队列单条取消不伤兄弟段
        const qCtrl = new AbortController();
        const q1 = host.translate(makeTask('Alpha', { signal: qCtrl.signal }));
        const q2 = host.translate(makeTask('Beta'));
        const q1Rejected = expect(q1).rejects.toThrow('移出队列');
        await Promise.resolve();
        qCtrl.abort(new Error('移出队列'));
        await q1Rejected;

        await vi.advanceTimersByTimeAsync(15);
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const qCmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(qCmd.text).toBe('Beta');
        mock.emit({ type: 'done', id: qCmd.id, text: '贝塔', ms: 1, steps: 1 });
        expect(await q2).toBe('贝塔');

        // 2) 推理中单条取消不发 Worker cancel，兄弟段正常返回
        const bCtrl1 = new AbortController();
        const bCtrl2 = new AbortController();
        const b1 = host.translate(makeTask('One', { signal: bCtrl1.signal }));
        const b2 = host.translate(makeTask('Two', { signal: bCtrl2.signal }));
        await vi.advanceTimersByTimeAsync(15);
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const bCmd = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(bCmd.text).toBe('One\nTwo');

        const b1Rejected = expect(b1).rejects.toThrow('只取消第一条');
        bCtrl1.abort(new Error('只取消第一条'));
        await b1Rejected;
        expect(mock.sent.some(c => c.type === 'cancel')).toBe(false);

        mock.emit({ type: 'done', id: bCmd.id, text: '一\n二', ms: 2, steps: 2 });
        expect(await b2).toBe('二');

        // 3) 推理中全部取消才发 Worker cancel
        const aCtrl1 = new AbortController();
        const aCtrl2 = new AbortController();
        const a1 = host.translate(makeTask('Three', { signal: aCtrl1.signal }));
        const a2 = host.translate(makeTask('Four', { signal: aCtrl2.signal }));
        await vi.advanceTimersByTimeAsync(15);
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(3));
        const aCmd = mock.sent[2] as Extract<OffscreenCommand, { type: 'translate' }>;

        const a1Rejected = expect(a1).rejects.toThrow('取消1');
        const a2Rejected = expect(a2).rejects.toThrow('取消2');
        aCtrl1.abort(new Error('取消1'));
        expect(mock.sent.some(c => c.type === 'cancel')).toBe(false);
        aCtrl2.abort(new Error('取消2'));
        expect(mock.sent.some(c => c.type === 'cancel' && c.id === aCmd.id)).toBe(true);
        mock.emit({ type: 'cancelled', id: aCmd.id });
        await Promise.all([a1Rejected, a2Rejected]);
    });

    it('拆回失败降级：批长>=4 先二分重试；二分仍失败再逐段降级单译', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        // 场景 A：4 段拆回错行 -> 二分两批各 2 段 -> 两批均成功
        const p4 = ['S1', 'S2', 'S3', 'S4'].map(t => host.translate(makeTask(t)));
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const c4 = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(c4.text).toBe('S1\nS2\nS3\nS4');
        mock.emit({ type: 'done', id: c4.id, text: '只有两行\n错误输出', ms: 1, steps: 2 });

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const left = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(left.text).toBe('S1\nS2');
        mock.emit({ type: 'done', id: left.id, text: '译1\n译2', ms: 1, steps: 2 });

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(3));
        const right = mock.sent[2] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(right.text).toBe('S3\nS4');
        mock.emit({ type: 'done', id: right.id, text: '译3\n译4', ms: 1, steps: 2 });
        expect(await Promise.all(p4)).toEqual(['译1', '译2', '译3', '译4']);

        // 场景 B：4 段失败 -> 二分仍失败 -> 逐段降级单译
        const pFallback = ['A', 'B', 'C', 'D'].map(t => host.translate(makeTask(t)));
        const trCmds = () => mock.sent.filter(c => c.type === 'translate') as Array<Extract<OffscreenCommand, { type: 'translate' }>>;

        await vi.waitFor(() => expect(trCmds().length).toBe(4));
        mock.emit({ type: 'done', id: trCmds()[3].id, text: '损坏', ms: 1, steps: 1 });

        await vi.waitFor(() => expect(trCmds().length).toBe(5));
        expect(trCmds()[4].text).toBe('A\nB');
        mock.emit({ type: 'done', id: trCmds()[4].id, text: '仍损坏', ms: 1, steps: 1 });

        await vi.waitFor(() => expect(trCmds().length).toBe(6));
        expect(trCmds()[5].text).toBe('A');
        mock.emit({ type: 'done', id: trCmds()[5].id, text: '单A', ms: 1, steps: 1 });

        await vi.waitFor(() => expect(trCmds().length).toBe(7));
        expect(trCmds()[6].text).toBe('B');
        mock.emit({ type: 'done', id: trCmds()[6].id, text: '单B', ms: 1, steps: 1 });

        await vi.waitFor(() => expect(trCmds().length).toBe(8));
        expect(trCmds()[7].text).toBe('C\nD');
        mock.emit({ type: 'done', id: trCmds()[7].id, text: '右1\n右2', ms: 1, steps: 2 });
        expect(await Promise.all(pFallback)).toEqual(['单A', '单B', '右1', '右2']);
    });

    it('verifiedFiles 内存缓存命中跳过 missingFiles，清缓存/初始化/缺包异常时失效', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const missingSpy = vi.spyOn(store, 'missingFiles');
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        const trCmds = () => mock.sent.filter(c => c.type === 'translate') as Array<Extract<OffscreenCommand, { type: 'translate' }>>;
        const runOne = async (text: string) => {
            const prevCount = trCmds().length;
            const p = host.translate(makeTask(text, { priority: 'interactive' }));
            await vi.waitFor(() => expect(trCmds().length).toBe(prevCount + 1));
            const last = trCmds()[prevCount];
            mock.emit({ type: 'done', id: last.id, text: `ok:${text}`, ms: 1, steps: 1 });
            return p;
        };

        await runOne('First');
        expect(missingSpy).toHaveBeenCalledTimes(1);

        // 命中 verifiedFiles，不再调用 missingFiles
        await runOne('Second');
        expect(missingSpy).toHaveBeenCalledTimes(1);

        // Worker 报缺包异常 -> 清空 verifiedFiles，下次重新校验
        const pErr = host.translate(makeTask('Third', { priority: 'interactive' }));
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(3));
        const errCmd = (mock.sent.filter(c => c.type === 'translate') as Array<Extract<OffscreenCommand, { type: 'translate' }>>)[2];
        mock.emit({ type: 'error', id: errCmd.id, error: 'TinyTranslate 本地模型尚未就绪（缺少：core.ttpack）' });
        await expect(pErr).rejects.toThrow('core.ttpack');

        await runOne('Fourth');
        expect(missingSpy).toHaveBeenCalledTimes(2);

        // clearCache 后清空 verifiedFiles
        await host.clearCache();
        await seedPair(store);
        await runOne('Fifth');
        expect(missingSpy).toHaveBeenCalledTimes(3);

        // initialize 也会清空 verifiedFiles 重新核验
        await host.initialize({ sources: ['en'], to: 'zh-Hans' });
        expect(missingSpy).toHaveBeenCalledTimes(4);
    });

    it('冷启动 ensureOffscreen 期间批内部分取消重打包后仍一次拆回成功，不触发降级', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();

        let resolveCreate!: () => void;
        const createGate = new Promise<void>(resolve => { resolveCreate = resolve; });
        let createEntered = false;
        const slowBridge: OffscreenBridge = {
            ...mock.bridge,
            async createDocument() {
                createEntered = true;
                await createGate;
                await mock.bridge.createDocument();
            },
        };
        const host = new TinyTranslateHost({ store, bridge: slowBridge });

        const c2 = new AbortController();
        const p1 = host.translate(makeTask('One'));
        const p2 = host.translate(makeTask('Two', { signal: c2.signal }));
        const p3 = host.translate(makeTask('Three'));
        const p4 = host.translate(makeTask('Four'));

        await vi.waitFor(() => expect(createEntered).toBe(true));
        const p2Rejected = expect(p2).rejects.toThrow('冷启动取消第2段');
        c2.abort(new Error('冷启动取消第2段'));
        resolveCreate();
        await p2Rejected;

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const cmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd.text).toBe('One\nThree\nFour');

        mock.emit({ type: 'done', id: cmd.id, text: '一\n三\n四', ms: 3, steps: 3 });
        expect(await Promise.all([p1, p3, p4])).toEqual(['一', '三', '四']);
        // 严格只发 1 次 RPC，无冗余二分或单段降级
        expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1);
    });

    it('verifiedEpoch 防止 clearCache 前发出的 missingFiles 返回后回写脏缓存', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });

        let resolveFirstMissing!: (value: string[]) => void;
        let callCount = 0;
        const missingSpy = vi.spyOn(store, 'missingFiles').mockImplementation(async () => {
            callCount++;
            if (callCount === 1) {
                return new Promise<string[]>(resolve => { resolveFirstMissing = resolve; });
            }
            return ['core.ttpack'];
        });

        const first = host.translate(makeTask('Stale check', { priority: 'interactive' }));
        await vi.waitFor(() => expect(callCount).toBe(1));

        // 并发触发 clearCache，递增 verifiedEpoch
        await host.clearCache();
        resolveFirstMissing([]);
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const cmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        mock.emit({ type: 'done', id: cmd.id, text: '旧结果', ms: 1, steps: 1 });
        await first;

        // 由于 epoch 已变化，旧 missingFiles([]) 不能回写 verifiedFiles，下次必须重新校验并报缺包
        await expect(host.translate(makeTask('After clear', { priority: 'interactive' }))).rejects.toThrow('core.ttpack');
        expect(missingSpy).toHaveBeenCalledTimes(2);
    });

    it('Worker 忙碌期间队列自然攒批，空闲瞬间立即 flush 不额外等 15ms', async () => {
        vi.useFakeTimers();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ concurrency: 1, store, bridge: mock.bridge });

        const pBusy = host.translate(makeTask('Busy', { priority: 'interactive' }));
        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(1));
        const busyCmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;

        // Worker 忙碌时进来 2 个短段（不满 4 段，未到 15ms）
        const p1 = host.translate(makeTask('One'));
        const p2 = host.translate(makeTask('Two'));
        await Promise.resolve();
        await Promise.resolve();

        // Worker 完成瞬间立即 flush 成 2 段微批，不推进 fake timer
        mock.emit({ type: 'done', id: busyCmd.id, text: '忙', ms: 1, steps: 1 });
        expect(await pBusy).toBe('忙');

        await vi.waitFor(() => expect(mock.sent.filter(c => c.type === 'translate').length).toBe(2));
        const batchCmd = mock.sent[1] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(batchCmd.text).toBe('One\nTwo');
        mock.emit({ type: 'done', id: batchCmd.id, text: '一\n二', ms: 2, steps: 2 });
        expect(await Promise.all([p1, p2])).toEqual(['一', '二']);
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

describe('PaceAPI 优先路由', () => {
    const api = { enabled: true, url: 'http://127.0.0.1:8765', apiKey: 'test-key' };
    const task = (text: string, purpose: 'page' | 'test' = 'page', signal?: AbortSignal) =>
        providerTask(new Config({ tinyTranslatePaceApi: api, sourceLanguages: ['en'] }),
            'tinytranslate', text, 'doc', purpose, signal);

    function setup(allowed = true) {
        const mock = createMockBridge();
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        const host = new TinyTranslateHost({ store, bridge: mock.bridge });
        vi.stubGlobal('chrome', { permissions: { contains: vi.fn().mockResolvedValue(allowed) } });
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        return { mock, host, store, fetch };
    }

    afterEach(() => vi.unstubAllGlobals());

    it('未下载浏览器模型也能单译和按原顺序批译，不向 Offscreen 传凭据', async () => {
        const { host, mock, fetch } = setup();
        fetch.mockResolvedValueOnce(Response.json({ translation: '你好' }))
            .mockResolvedValueOnce(Response.json({ translations: ['打开', '关闭'] }));
        expect(await host.translate(task('Hello', 'test'))).toBe('你好');
        expect(await Promise.all(['Open', 'Close'].map(text => host.translate(task(text))))).toEqual(['打开', '关闭']);
        expect(fetch.mock.calls[0][0]).toBe(api.url + '/v1/translate');
        expect(fetch.mock.calls[0][1]).toMatchObject({
            redirect: 'error', credentials: 'omit', headers: { Authorization: 'Bearer test-key' },
        });
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ text: 'Hello', src: 'en', tgt: 'zh', beam: 2 });
        expect(JSON.parse(fetch.mock.calls[1][1].body).texts).toEqual(['Open', 'Close']);
        expect(mock.stats().createCalls).toBe(0);
        expect(await host.getStatus({ sources: ['en'], to: 'zh-Hans' })).toMatchObject({
            backend: 'paceapi', backendLabel: '本机 SiliconPace',
        });
    });

    it.each(['拒绝授权', '离线', '超时', '401', '503', '错位批次'])('%s 回退原浏览器路径', async reason => {
        const { host, mock, store, fetch } = setup(reason !== '拒绝授权');
        await seedPair(store);
        if (reason === '离线') fetch.mockRejectedValue(new TypeError());
        else if (reason === '超时') fetch.mockImplementation((_url, { signal }) =>
            new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
        else if (reason === '错位批次') fetch.mockResolvedValue(Response.json({ translations: ['错'] }));
        else fetch.mockResolvedValue(new Response(null, { status: Number(reason) || 403 }));
        const batch = reason === '错位批次';
        const result = batch ? Promise.all(['Open', 'Close'].map(text => host.translate(task(text))))
            : host.translate({ ...task('Hello', 'test'), timeout: reason === '超时' ? 20 : undefined });
        await vi.waitFor(() => expect(mock.sent[0]?.type).toBe('translate'));
        expect(fetch).toHaveBeenCalledTimes(reason === '拒绝授权' ? 0 : 1);
        expect(JSON.stringify(mock.sent)).not.toMatch(/test-key|127\.0\.0\.1/);
        const cmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        mock.emit({ type: 'done', id: cmd.id, backend: 'wasm-pool', text: batch ? '打开\n关闭' : '你好', ms: 1, steps: 1 });
        expect(await result).toEqual(batch ? ['打开', '关闭'] : '你好');
        expect((await host.getStatus({ sources: ['en'], to: 'zh-Hans' })).backend).toBe('wasm-pool');
        await host.closeOffscreen();
    });

    it('取消中止 HTTP，不重跑浏览器推理', async () => {
        const { host, mock, fetch } = setup();
        const controller = new AbortController();
        fetch.mockImplementation((_url, { signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
            controller.abort();
        }));
        await expect(host.translate(task('Hello', 'test', controller.signal))).rejects.toMatchObject({ name: 'AbortError' });
        expect(mock.sent).toHaveLength(0);
    });

    it('滚动批次排队时最近进入批次优先，同批次按阅读顺序出队', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge, concurrency: 1, idleMs: 60_000 });
        const long = (label: string) => `${label}: ` + 'word '.repeat(50);

        const pGate = host.translate(makeTask(long('Gate'), { priority: 'visible', batchOrder: { batch: 1, index: 0 } }));
        await vi.waitFor(() => expect(mock.sent.length).toBe(1));

        const pB1 = host.translate(makeTask(long('B1-1'), { priority: 'visible', batchOrder: { batch: 1, index: 1 } }));
        const pB2_1 = host.translate(makeTask(long('B2-1'), { priority: 'visible', batchOrder: { batch: 2, index: 1 } }));
        const pB2_0 = host.translate(makeTask(long('B2-0'), { priority: 'visible', batchOrder: { batch: 2, index: 0 } }));

        const order: string[] = [];
        for (let i = 0; i < 4; i++) {
            await vi.waitFor(() => expect(mock.sent.length).toBe(i + 1));
            const cmd = mock.sent[i] as Extract<OffscreenCommand, { type: 'translate' }>;
            order.push(cmd.text.split(':')[0]);
            mock.emit({ type: 'done', id: cmd.id, backend: 'wasm-pool', text: `ok-${i}`, ms: 1, steps: 1 });
        }

        await Promise.all([pGate, pB1, pB2_1, pB2_0]);
        expect(order).toEqual(['Gate', 'B2-0', 'B2-1', 'B1-1']);
        await host.closeOffscreen();
    });

    it('开启 WebGPU 时短段微批同样合并并透传 webGpu: true', async () => {
        const store = new TinyTranslatePackStore(() => createMockIdbFactory());
        await seedPair(store);
        const mock = createMockBridge();
        const host = new TinyTranslateHost({ store, bridge: mock.bridge, concurrency: 1, idleMs: 60_000 });
        const cfg = new Config({ tinyTranslateWebGpu: true, sourceLanguages: ['en'], to: 'zh-Hans' });
        const t1 = providerTask(cfg, 'tinytranslate', 'Open settings.', 'tab-1', 'page');
        const t2 = providerTask(cfg, 'tinytranslate', 'Close window.', 'tab-1', 'page');
        const p = Promise.all([host.translate(t1), host.translate(t2)]);
        await vi.waitFor(() => expect(mock.sent.length).toBe(1));
        const cmd = mock.sent[0] as Extract<OffscreenCommand, { type: 'translate' }>;
        expect(cmd.webGpu).toBe(true);
        expect(cmd.text).toBe('Open settings.\nClose window.');
        mock.emit({ type: 'done', id: cmd.id, backend: 'webgpu', text: '打开设置。\n关闭窗口。', ms: 1, steps: 1 });
        expect(await p).toEqual(['打开设置。', '关闭窗口。']);
        await host.closeOffscreen();
    });
});
