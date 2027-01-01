import { InferenceRouter } from '../entrypoints/offscreen/router';
import { TinyTranslateWebGpuRunner } from '../entrypoints/offscreen/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerPool } from '../entrypoints/offscreen/pool';
import { packStore } from '../entrypoints/providers/tinytranslate/store';
import type { WorkerCommand, WorkerEvent } from '../entrypoints/providers/tinytranslate/types';

const job = (id: string) => ({
    type: 'translate' as const, id, src: 'en', tgt: 'zh', text: id, beam: 1, isHtml: false, ctrlMask: 0,
});

function setup(size: number, threads = 1, failSecond = false, variant = 'relaxed') {
    vi.spyOn(packStore, 'getPack').mockImplementation(async file => ({
        file, bytes: new ArrayBuffer(8), rawBytes: 8, updatedAt: 0,
    }));
    vi.spyOn(packStore, 'getPacks').mockImplementation(async files =>
        new Map(files.map(file => [file, { file, bytes: new ArrayBuffer(8), rawBytes: 8, updatedAt: 0 }])));
    const workers: FakeWorker[] = [];
    class FakeWorker {
        onmessage?: (event: { data: WorkerEvent }) => void;
        terminate = vi.fn();
        commands: WorkerCommand[] = [];
        reply(data: WorkerEvent) {
            this.onmessage?.({ data });
        }
        postMessage(cmd: WorkerCommand) {
            this.commands.push(cmd);
            if (cmd.type === 'init') {
                if (cmd.threads! > 1 || (failSecond && workers.length === 2)) {
                    this.reply({ type: 'error', error: '启动失败' });
                } else this.reply({ type: 'ready', variant });
            }
            if (cmd.type === 'loadCore' || cmd.type === 'loadPacks') this.reply({ type: 'coreLoaded', ms: 1 });
            if (cmd.type === 'loadPack') this.reply({ type: 'packLoaded', kind: cmd.kind, lang: cmd.lang });
        }
        done(id: string) {
            this.reply({ type: 'done', id, text: id, ms: 1, steps: 1 });
        }
    }
    const pool = new WorkerPool(() => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker as unknown as Worker;
    }, size, threads);
    return { pool, workers };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Offscreen Worker Pool', () => {
    it('MT 初始化失败切回普通池，预热仅加载一次 core，两个槽可乱序返回', async () => {
        const { pool, workers } = setup(2, 3);
        await pool.run({ type: 'warmup' });
        await pool.run({ type: 'warmup' });
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        expect(workers[1].commands.map(c => c.type)).toEqual(['init', 'loadCore']);
        const a = pool.run(job('a'));
        const b = pool.run(job('b'));
        await vi.waitFor(() => expect(workers[2].commands.at(-1)).toEqual(job('b')));
        workers[2].done('b');
        await expect(b).resolves.toMatchObject({ text: 'b' });
        workers[1].done('a');
        await expect(a).resolves.toMatchObject({ text: 'a' });
        expect(workers[1].commands.filter(c => c.type === 'loadCore')).toHaveLength(1);
        pool.dispose();
    });

    it('副槽启动失败时复用主槽，排队取消只移除目标项', async () => {
        const { pool, workers } = setup(2, 1, true);
        const a = pool.run(job('a'));
        const b = pool.run(job('b'));
        const c = pool.run(job('c'));
        pool.cancel('c');
        await expect(c).resolves.toEqual({ type: 'cancelled', id: 'c' });
        await vi.waitFor(() => expect(workers[0].commands.at(-1)).toEqual(job('a')));
        workers[0].done('a');
        await a;
        await vi.waitFor(() => expect(workers[0].commands.at(-1)).toEqual(job('b')));
        workers[0].done('b');
        await expect(b).resolves.toMatchObject({ text: 'b' });
        expect(workers).toHaveLength(2);
        pool.dispose();
    });

    it.each(['simd', 'scalar'])('%s 兼容路径按单槽推理', async variant => {
        const { pool, workers } = setup(3, 1, false, variant);
        await pool.run({ type: 'warmup' });
        const a = pool.run(job('a'));
        const b = pool.run(job('b'));
        await vi.waitFor(() => expect(workers[0].commands.at(-1)).toEqual(job('a')));
        workers[0].done('a');
        await expect(a).resolves.toMatchObject({ backend: 'wasm-single' });
        await vi.waitFor(() => expect(workers[0].commands.at(-1)).toEqual(job('b')));
        workers[0].done('b');
        await b;
        expect(workers).toHaveLength(1);
        pool.dispose();
    });

    it('取消无响应只销毁卡住的槽', async () => {
        vi.useFakeTimers();
        const { pool, workers } = setup(2);
        const a = pool.run(job('a'));
        const b = pool.run(job('b'));
        await vi.advanceTimersByTimeAsync(0);
        pool.cancel('a');
        expect(workers[0].commands.at(-1)).toEqual({ type: 'cancel', id: 'a' });
        await vi.advanceTimersByTimeAsync(2500);
        await expect(a).resolves.toMatchObject({ type: 'cancelled' });
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        expect(workers[1].terminate).not.toHaveBeenCalled();
        workers[1].done('b');
        await expect(b).resolves.toMatchObject({ text: 'b' });
        pool.dispose();
    });

    it('共享编译 WebAssembly.Module，单事务批读并缓存原始模型包，warmup 支持全语对预热', async () => {
        const { pool, workers } = (() => {
            const getPacks = vi.spyOn(packStore, 'getPacks').mockImplementation(async files =>
                new Map(files.map(file => [file, { file, bytes: new ArrayBuffer(16), rawBytes: 16, updatedAt: 0 }])));
            const ws: Array<{ commands: WorkerCommand[]; onmessage?: (e: { data: WorkerEvent }) => void; terminate: ReturnType<typeof vi.fn>; done: (id: string) => void }> = [];
            class FakeWorker {
                onmessage?: (event: { data: WorkerEvent }) => void;
                terminate = vi.fn();
                commands: WorkerCommand[] = [];
                postMessage(cmd: WorkerCommand) {
                    this.commands.push(cmd);
                    if (cmd.type === 'init') this.onmessage?.({ data: { type: 'ready', variant: cmd.variant ?? 'relaxed' } });
                    if (cmd.type === 'loadCore' || cmd.type === 'loadPacks') this.onmessage?.({ data: { type: 'coreLoaded', ms: 1 } });
                    if (cmd.type === 'loadPack') this.onmessage?.({ data: { type: 'packLoaded', kind: cmd.kind, lang: cmd.lang } });
                }
                done(id: string) {
                    this.onmessage?.({ data: { type: 'done', id, text: id, ms: 1, steps: 1 } });
                }
            }
            const loadModule = vi.fn(async () => ({ variant: 'relaxed', module: { tag: 'shared' } as unknown as WebAssembly.Module }));
            const p = new WorkerPool(() => {
                const w = new FakeWorker();
                ws.push(w);
                return w as unknown as Worker;
            }, 2, 1, { loadModule });
            return { pool: p, workers: ws };
        })();

        const getPacksSpy = vi.mocked(packStore.getPacks);
        await pool.run({ type: 'warmup', src: 'en', tgt: 'zh' });
        expect(getPacksSpy).toHaveBeenCalledTimes(1);
        expect(getPacksSpy.mock.calls[0][0]).toEqual(['core.ttpack', 'en.ttpack', 'en_in.ttpack', 'zh.ttpack', 'zh_out.ttpack']);
        expect(workers[0].commands.map(c => c.type)).toEqual(['init', 'loadPacks']);

        // 并发双槽应复用共享 WebAssembly.Module 与 packCache（不再触发第二次 getPacks）
        const a = pool.run(job('a'));
        const b = pool.run(job('b'));
        await vi.waitFor(() => expect(workers[1].commands.at(-1)).toEqual(job('b')));
        expect(getPacksSpy).toHaveBeenCalledTimes(1);
        expect(workers[0].commands[0]).toMatchObject({ type: 'init', module: { tag: 'shared' } });
        expect(workers[1].commands[0]).toMatchObject({ type: 'init', module: { tag: 'shared' } });
        expect(workers[1].commands.map(c => c.type)).toEqual(['init', 'loadPacks', 'translate']);
        workers[0].done('a');
        workers[1].done('b');
        await Promise.all([a, b]);
        pool.dispose();
    });
});

describe('WebGPU 路由', () => {
    const input = { ...job('hello'), webGpu: true };
    const gpu = TinyTranslateWebGpuRunner.prototype;
    function setupRouter() {
        const { pool } = setup(3);
        const wasm = vi.spyOn(pool, 'run').mockResolvedValue({ type: 'done', id: input.id, text: '回退', ms: 1, steps: 1 });
        const available = vi.spyOn(TinyTranslateWebGpuRunner, 'isAvailable').mockResolvedValue(true);
        vi.spyOn(gpu, 'init').mockResolvedValue();
        vi.spyOn(gpu, 'loadCore').mockReturnValue(1);
        vi.spyOn(gpu, 'loadPack').mockImplementation(() => {});
        const translate = vi.spyOn(gpu, 'translate').mockResolvedValue({ text: '你好', cancelled: false, ms: 1, steps: 1 });
        return { router: new InferenceRouter(pool), available, translate, wasm };
    }

    it('greedy 含换行微批命中 WebGPU，关闭、长句和 beam=2 不初始化 GPU', async () => {
        const { router, available, wasm } = setupRouter();
        for (const patch of [{ webGpu: false }, { text: 'a'.repeat(521) }, { beam: 2 }]) {
            await expect(router.run({ ...input, ...patch })).resolves.toMatchObject({ text: '回退' });
        }
        expect(available).not.toHaveBeenCalled();
        await expect(router.run(input)).resolves.toMatchObject({ backend: 'webgpu', text: '你好' });
        await expect(router.run({ ...input, id: 'batch', text: 'Open.\nClose.' })).resolves.toMatchObject({ backend: 'webgpu', text: '你好' });
        expect(wasm).toHaveBeenCalledTimes(3);
    });

    it.each(['不可用', '编译失败', 'device.lost'])('%s 自动重试 WASM', async failure => {
        const { router, available, translate, wasm } = setupRouter();
        if (failure === '不可用') available.mockResolvedValue(false);
        else if (failure === '编译失败') vi.mocked(gpu.init).mockRejectedValue(new Error(failure));
        else translate.mockRejectedValue(new Error(failure));
        await expect(router.run(input)).resolves.toMatchObject({ text: '回退' });
        expect(wasm).toHaveBeenCalledWith(input);
    });
});
