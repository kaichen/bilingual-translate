import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_YIELD_SLICE_MS,
    TinyTranslateWasmRunner,
    type TinyTranslateWasmExports,
} from '@/entrypoints/offscreen/worker';
import { TinyTranslatePackStore } from '@/entrypoints/providers/tinytranslate/store';
import type { StoredPackRecord } from '@/entrypoints/providers/tinytranslate/types';

function makeValidPack(payload = 'ok'): ArrayBuffer {
    const raw = new TextEncoder().encode(`TTPACK03${payload}`);
    const out = new ArrayBuffer(raw.byteLength);
    new Uint8Array(out).set(raw);
    return out;
}

function seedRunner(runner: TinyTranslateWasmRunner) {
    runner.loadCore(makeValidPack('core'));
    runner.loadPack('lang', 'en', makeValidPack('en'));
    runner.loadPack('in', 'en', makeValidPack('en_in'));
    runner.loadPack('lang', 'zh', makeValidPack('zh'));
    runner.loadPack('out', 'zh', makeValidPack('zh_out'));
}

function createFakeWasmExports(options: {
    outputs: string[];
    onStep?: (step: number, memory: WebAssembly.Memory) => void;
    onFreeStream?: (memory: WebAssembly.Memory, lastRange: { ptr: number; len: number }) => void;
}) {
    const memory = new WebAssembly.Memory({ initial: 1 });
    let heap = 64;
    const allocs = new Map<number, number>();
    let step = 0;
    let streamFreed = 0;
    let nextCalls = 0;
    const lastRange = { ptr: 0, len: 0 };

    const writeCString = (text: string) => {
        const bytes = new TextEncoder().encode(`${text}\0`);
        const ptr = heap;
        heap += bytes.length + 16;
        new Uint8Array(memory.buffer).set(bytes, ptr);
        lastRange.ptr = ptr;
        lastRange.len = bytes.length;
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
        tinytranslate_dealloc: (p) => {
            allocs.delete(p);
        },
        tinytranslate_core_load: () => 101,
        tinytranslate_core_free: () => {},
        tinytranslate_load: () => 202,
        tinytranslate_free: () => {},
        tinytranslate_stream_new: () => {
            step = 0;
            return 303;
        },
        tinytranslate_stream_next: () => {
            nextCalls++;
            if (step >= options.outputs.length) {
                options.onStep?.(step + 1, memory);
                return 0;
            }
            const out = options.outputs[step];
            step++;
            options.onStep?.(step, memory);
            return writeCString(out);
        },
        tinytranslate_stream_free: () => {
            streamFreed++;
            options.onFreeStream?.(memory, lastRange);
        },
    };

    return {
        exports,
        memory,
        allocs,
        stats: () => ({ streamFreed, nextCalls, step }),
    };
}

function makeFakeReq(id = 'req-1') {
    return {
        id,
        src: 'en',
        tgt: 'zh',
        text: 'Hello world',
        isHtml: false,
        beam: 2,
        ctrlMask: 0,
    };
}

function createFakeIdb(options: {
    records: Array<{ file: string; rawBytes: number; gzipBytes?: number; updatedAt: number; bytes?: ArrayBuffer }>;
    mode: 'getAllKeys' | 'openKeyCursor';
    forbidBytesAccess?: boolean;
}) {
    const getAllKeysCalls = vi.fn();
    const openKeyCursorCalls = vi.fn();
    const openCursorCalls = vi.fn();
    const getCalls = vi.fn();
    const dbOpenCalls = vi.fn();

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

    const materialisedRecords = options.records.map((item) => {
        const record = {
            file: item.file,
            rawBytes: item.rawBytes,
            gzipBytes: item.gzipBytes,
            updatedAt: item.updatedAt,
        } as StoredPackRecord;
        if (options.forbidBytesAccess) {
            Object.defineProperty(record, 'bytes', {
                enumerable: true,
                get() {
                    throw new Error(`不应读取 ${item.file} 的 ArrayBuffer 字节`);
                },
            });
        } else {
            record.bytes = item.bytes ?? makeValidPack(item.file);
        }
        return record;
    });

    const objectStore: Record<string, unknown> = {
        get: (key: string) => {
            getCalls(key);
            return makeReq(() => materialisedRecords.find(r => r.file === key));
        },
        openCursor: () => {
            openCursorCalls();
            let index = 0;
            const req = {
                result: null as IDBCursorWithValue | null,
                error: null as DOMException | null,
                onsuccess: null as ((ev: Event) => void) | null,
                onerror: null as ((ev: Event) => void) | null,
            } as unknown as IDBRequest<IDBCursorWithValue | null>;
            const step = () => {
                if (index >= materialisedRecords.length) {
                    (req as { result: IDBCursorWithValue | null }).result = null;
                    req.onsuccess?.(new Event('success'));
                    return;
                }
                const value = materialisedRecords[index++];
                (req as { result: IDBCursorWithValue }).result = {
                    value,
                    continue: () => queueMicrotask(step),
                } as unknown as IDBCursorWithValue;
                req.onsuccess?.(new Event('success'));
            };
            queueMicrotask(step);
            return req;
        },
    };

    if (options.mode === 'getAllKeys') {
        objectStore.getAllKeys = () => {
            getAllKeysCalls();
            return makeReq(() => materialisedRecords.map(r => r.file));
        };
    }

    if (options.mode === 'openKeyCursor') {
        objectStore.openKeyCursor = () => {
            openKeyCursorCalls();
            let index = 0;
            const req = {
                result: null as IDBCursor | null,
                error: null as DOMException | null,
                onsuccess: null as ((ev: Event) => void) | null,
                onerror: null as ((ev: Event) => void) | null,
            } as unknown as IDBRequest<IDBCursor | null>;
            const step = () => {
                if (index >= materialisedRecords.length) {
                    (req as { result: IDBCursor | null }).result = null;
                    req.onsuccess?.(new Event('success'));
                    return;
                }
                const key = materialisedRecords[index++].file;
                (req as { result: IDBCursor }).result = {
                    key,
                    continue: () => queueMicrotask(step),
                } as unknown as IDBCursor;
                req.onsuccess?.(new Event('success'));
            };
            queueMicrotask(step);
            return req;
        };
    }

    const db = {
        objectStoreNames: { contains: () => true } as unknown as DOMStringList,
        createObjectStore: () => ({} as IDBObjectStore),
        close: () => {},
        transaction: () => ({
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => objectStore,
        }),
    } as unknown as IDBDatabase;

    const factory = {
        open: () => {
            dbOpenCalls();
            const req = {
                result: db,
                error: null,
                onupgradeneeded: null,
                onsuccess: null,
                onerror: null,
                onblocked: null,
            } as unknown as IDBOpenDBRequest;
            queueMicrotask(() => {
                req.onsuccess?.(new Event('success'));
            });
            return req;
        },
    } as unknown as IDBFactory;

    return {
        factory,
        spies: {
            getAllKeysCalls,
            openKeyCursorCalls,
            openCursorCalls,
            getCalls,
            dbOpenCalls,
        },
    };
}

describe('TinyTranslateWasmRunner — MessageChannel 时间片让出与单次解码', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('默认时间片为 12ms，多步解码仅在时间片到期时让出且结束后仅解码一次最终字符串', async () => {
        expect(DEFAULT_YIELD_SLICE_MS).toBe(12);

        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
        const yieldCalls: number[] = [];

        const wasm = createFakeWasmExports({
            outputs: ['你', '你好', '你好，', '你好，世', '你好，世界', '你好，世界！'],
            onStep: (step) => {
                // 每步耗时 4ms：第 3 步(12ms)和第 6 步(24ms)触发让出，共让出 2 次
                if (step <= 6) fakeNow += 4;
            },
            onFreeStream: (mem, range) => {
                // 若 readCString 误放在 finally 之后，此处清零会导致读到空串/乱码
                if (range.ptr && range.len) {
                    new Uint8Array(mem.buffer).fill(0, range.ptr, range.ptr + range.len);
                }
            },
        });

        const runner = new TinyTranslateWasmRunner(
            wasm.exports,
            async () => {
                yieldCalls.push(fakeNow);
                fakeNow += 0;
            },
            12,
        );
        seedRunner(runner);

        const result = await runner.translate(makeFakeReq('slice-ok'));
        expect(result.cancelled).toBe(false);
        if (!result.cancelled) {
            expect(result.text).toBe('你好，世界！');
            expect(result.steps).toBe(6);
        }
        expect(yieldCalls).toEqual([12, 24]);
        expect(decodeSpy).toHaveBeenCalledTimes(1);
        expect(wasm.stats().streamFreed).toBe(1);
        expect(wasm.allocs.size).toBe(0);
    });

    it('WASM memory.grow 后仍能安全读取最终指针', async () => {
        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

        const wasm = createFakeWasmExports({
            outputs: ['alpha', 'beta', '最终文本-grown'],
            onStep: (step, mem) => {
                fakeNow += 2;
                if (step === 3) {
                    // 在最后一步之后返回前扩容，验证 readCString 重新获取 memory.buffer
                    mem.grow(2);
                }
            },
        });

        const runner = new TinyTranslateWasmRunner(wasm.exports, async () => {}, 12);
        seedRunner(runner);

        const result = await runner.translate(makeFakeReq('grow-ok'));
        expect(result.cancelled).toBe(false);
        if (!result.cancelled) {
            expect(result.text).toBe('最终文本-grown');
            expect(result.steps).toBe(3);
        }
        expect(wasm.stats().streamFreed).toBe(1);
        expect(wasm.allocs.size).toBe(0);
    });

    it('空流返回空字符串且正确释放资源', async () => {
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
        const wasm = createFakeWasmExports({ outputs: [] });
        const runner = new TinyTranslateWasmRunner(wasm.exports, async () => {}, 12);
        seedRunner(runner);

        const result = await runner.translate(makeFakeReq('empty'));
        expect(result.cancelled).toBe(false);
        if (!result.cancelled) {
            expect(result.text).toBe('');
            expect(result.steps).toBe(0);
        }
        expect(decodeSpy).toHaveBeenCalledTimes(0);
        expect(wasm.stats().streamFreed).toBe(1);
        expect(wasm.allocs.size).toBe(0);
    });

    it('取消信号在当前时间片让出时立即中断，不解码也不继续推进 stream', async () => {
        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');

        const wasm = createFakeWasmExports({
            outputs: ['a', 'b', 'c', 'd'],
            onStep: () => {
                fakeNow += 6;
            },
        });

        let runner!: TinyTranslateWasmRunner;
        runner = new TinyTranslateWasmRunner(
            wasm.exports,
            async () => {
                runner.cancel('cancel-mid');
            },
            12,
        );
        seedRunner(runner);

        const result = await runner.translate(makeFakeReq('cancel-mid'));
        expect(result).toEqual({ cancelled: true });
        expect(wasm.stats().nextCalls).toBe(2);
        expect(decodeSpy).toHaveBeenCalledTimes(0);
        expect(wasm.stats().streamFreed).toBe(1);
        expect(wasm.allocs.size).toBe(0);
    });

    it('stream_next 同步阶段收到取消信号时无需等待时间片即刻退出', async () => {
        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
        const yieldSpy = vi.fn(async () => {});

        let runner!: TinyTranslateWasmRunner;
        const wasm = createFakeWasmExports({
            outputs: ['a', 'b'],
            onStep: (step) => {
                fakeNow += 1;
                if (step === 1) runner.cancel('cancel-sync');
            },
        });
        runner = new TinyTranslateWasmRunner(wasm.exports, yieldSpy, 12);
        seedRunner(runner);

        const result = await runner.translate(makeFakeReq('cancel-sync'));
        expect(result).toEqual({ cancelled: true });
        expect(yieldSpy).not.toHaveBeenCalled();
        expect(decodeSpy).not.toHaveBeenCalled();
        expect(wasm.stats().streamFreed).toBe(1);
        expect(wasm.allocs.size).toBe(0);
    });

    it('默认路径复用单实例 MessageChannel 并在 dispose 时关闭端口', async () => {
        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

        let constructed = 0;
        let postCalls = 0;
        let port1Closed = 0;
        let port2Closed = 0;

        class FakeMessageChannel {
            port1: { onmessage: ((ev: MessageEvent) => void) | null; close: () => void };
            port2: { postMessage: (data: unknown) => void; close: () => void };
            constructor() {
                constructed++;
                this.port1 = {
                    onmessage: null,
                    close: () => { port1Closed++; },
                };
                this.port2 = {
                    postMessage: () => {
                        postCalls++;
                        queueMicrotask(() => this.port1.onmessage?.({} as MessageEvent));
                    },
                    close: () => { port2Closed++; },
                };
            }
        }
        vi.stubGlobal('MessageChannel', FakeMessageChannel);

        const wasm = createFakeWasmExports({
            outputs: ['1', '2', '3', '4'],
            onStep: () => {
                fakeNow += 15;
            },
        });

        const runner = new TinyTranslateWasmRunner(wasm.exports);
        seedRunner(runner);

        const r1 = await runner.translate(makeFakeReq('mc-1'));
        const r2 = await runner.translate(makeFakeReq('mc-2'));
        expect(r1.cancelled).toBe(false);
        expect(r2.cancelled).toBe(false);
        expect(constructed).toBe(1);
        expect(postCalls).toBe(8);

        runner.dispose();
        expect(port1Closed).toBe(1);
        expect(port2Closed).toBe(1);
    });

    it('环境不支持 MessageChannel 时安全回退 setTimeout(0)', async () => {
        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        vi.stubGlobal('MessageChannel', undefined);

        const wasm = createFakeWasmExports({
            outputs: ['x', 'y'],
            onStep: () => {
                fakeNow += 15;
            },
        });

        const runner = new TinyTranslateWasmRunner(wasm.exports);
        seedRunner(runner);

        const result = await runner.translate(makeFakeReq('fallback-timeout'));
        expect(result.cancelled).toBe(false);
        if (!result.cancelled) {
            expect(result.text).toBe('y');
        }
        expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 0);
        runner.dispose();
    });
});

describe('TinyTranslatePackStore.missingFiles — IDB 零反序列化校验', () => {
    it('空文件列表直接返回空数组且不打开数据库', async () => {
        const fake = createFakeIdb({ records: [], mode: 'getAllKeys', forbidBytesAccess: true });
        const store = new TinyTranslatePackStore(() => fake.factory);

        expect(await store.missingFiles([])).toEqual([]);
        expect(fake.spies.dbOpenCalls).not.toHaveBeenCalled();
    });

    it('优先调用 getAllKeys()，零次读取 cursor 或大 ArrayBuffer 字节', async () => {
        const fake = createFakeIdb({
            records: [
                { file: 'core.ttpack', rawBytes: 20_000_000, updatedAt: 1 },
                { file: 'en.ttpack', rawBytes: 15_000_000, updatedAt: 2 },
                { file: 'zh.ttpack', rawBytes: 12_000_000, updatedAt: 3 },
            ],
            mode: 'getAllKeys',
            forbidBytesAccess: true,
        });
        const store = new TinyTranslatePackStore(() => fake.factory);

        const missing = await store.missingFiles(['core.ttpack', 'en.ttpack', 'en_in.ttpack', 'zh.ttpack', 'zh_out.ttpack']);
        expect(missing).toEqual(['en_in.ttpack', 'zh_out.ttpack']);
        expect(fake.spies.getAllKeysCalls).toHaveBeenCalledTimes(1);
        expect(fake.spies.openKeyCursorCalls).not.toHaveBeenCalled();
        expect(fake.spies.openCursorCalls).not.toHaveBeenCalled();
        expect(fake.spies.getCalls).not.toHaveBeenCalled();
    });

    it('无 getAllKeys 时回退 openKeyCursor()，仍零次读取 value/bytes', async () => {
        const fake = createFakeIdb({
            records: [
                { file: 'core.ttpack', rawBytes: 20_000_000, updatedAt: 1 },
                { file: 'en.ttpack', rawBytes: 15_000_000, updatedAt: 2 },
            ],
            mode: 'openKeyCursor',
            forbidBytesAccess: true,
        });
        const store = new TinyTranslatePackStore(() => fake.factory);

        const missing = await store.missingFiles(['core.ttpack', 'en.ttpack', 'ja.ttpack']);
        expect(missing).toEqual(['ja.ttpack']);
        expect(fake.spies.openKeyCursorCalls).toHaveBeenCalledTimes(1);
        expect(fake.spies.openCursorCalls).not.toHaveBeenCalled();
        expect(fake.spies.getCalls).not.toHaveBeenCalled();
    });

    it('保留 listPackMeta() 供设置页查询已缓存字节数', async () => {
        const fake = createFakeIdb({
            records: [
                { file: 'core.ttpack', rawBytes: 1024, gzipBytes: 512, updatedAt: 123 },
            ],
            mode: 'getAllKeys',
            forbidBytesAccess: false,
        });
        const store = new TinyTranslatePackStore(() => fake.factory);

        const metas = await store.listPackMeta();
        expect(metas).toEqual([
            { file: 'core.ttpack', rawBytes: 1024, gzipBytes: 512, updatedAt: 123 },
        ]);
        expect(fake.spies.openCursorCalls).toHaveBeenCalledTimes(1);
    });
});

describe('语对池与复读保护', () => {
    it('命中刷新 LRU，第四对淘汰最旧项，释放不重不漏', async () => {
        const { exports } = createFakeWasmExports({ outputs: ['译'] });
        let next = 0;
        exports.tinytranslate_load = () => ++next;
        const free = vi.spyOn(exports, 'tinytranslate_free');
        const runner = new TinyTranslateWasmRunner(exports);
        seedRunner(runner);
        for (const src of ['ja', 'fr', 'de']) {
            runner.loadPack('lang', src, makeValidPack());
            runner.loadPack('in', src, makeValidPack());
        }
        for (const src of ['en', 'ja', 'fr', 'en', 'de', 'en']) {
            await runner.translate({ ...makeFakeReq(), src });
        }
        expect(next).toBe(4);
        expect(free.mock.calls).toEqual([[2]]);
        runner.dispose();
        expect(free.mock.calls.flat().sort()).toEqual([1, 2, 3, 4]);
    });

    it('异常长尾复读提前停止并释放资源，正常长文与原文重复保留', async () => {
        const outputs = Array.from({ length: 96 }, (_, i) => '重复片段'.repeat(i + 1));
        const wasm = createFakeWasmExports({ outputs });
        wasm.memory.grow(1);
        const runner = new TinyTranslateWasmRunner(wasm.exports);
        seedRunner(runner);
        await expect(runner.translate(makeFakeReq())).rejects.toThrow('复读');
        expect(wasm.stats()).toMatchObject({ streamFreed: 1, nextCalls: 48 });
        expect(wasm.allocs.size).toBe(0);
        await expect(runner.translate({ ...makeFakeReq(), text: '合法'.repeat(48) })).resolves.toMatchObject({ steps: 96 });
        outputs.splice(0, outputs.length, ...Array.from({ length: 100 }, (_, i) => '正常的长段落'.repeat(3) + i + '哈哈哈'));
        await expect(runner.translate(makeFakeReq())).resolves.toMatchObject({ steps: 100 });
        outputs.fill('持续无进展');
        await expect(runner.translate(makeFakeReq())).rejects.toThrow('复读');
        expect(wasm.stats().step).toBe(64);
        expect(wasm.allocs.size).toBe(0);
        runner.dispose();
    });

    it('优先走 tinytranslate_stream_step_n + tinytranslate_stream_result 且支持 -2 复读熔断', async () => {
        const wasm = createFakeWasmExports({ outputs: [] });
        let calls = 0;
        let resultReads = 0;
        let repeatMode = false;
        const writeCString = (text: string) => {
            const bytes = new TextEncoder().encode(`${text}\0`);
            const p = wasm.exports.tinytranslate_alloc(bytes.length);
            new Uint8Array(wasm.memory.buffer).set(bytes, p);
            return p;
        };
        wasm.exports.tinytranslate_stream_step_n = (_s, n) => {
            calls++;
            if (repeatMode) return -2;
            return calls === 1 ? n : 0;
        };
        let lastResultPtr = 0;
        wasm.exports.tinytranslate_stream_result = () => {
            resultReads++;
            lastResultPtr = writeCString('一次读取的最终译文');
            return lastResultPtr;
        };
        const runner = new TinyTranslateWasmRunner(wasm.exports, async () => {}, 12);
        seedRunner(runner);

        const ok = await runner.translate(makeFakeReq('step-n-ok'));
        expect(ok).toMatchObject({ cancelled: false, text: '一次读取的最终译文', steps: 8 });
        expect(resultReads).toBe(1);
        expect(wasm.stats().nextCalls).toBe(0);
        if (lastResultPtr) wasm.exports.tinytranslate_dealloc(lastResultPtr, 0);

        repeatMode = true;
        await expect(runner.translate(makeFakeReq('step-n-repeat'))).rejects.toThrow('复读');
        expect(wasm.stats().streamFreed).toBe(2);
        runner.dispose();
    });
});
