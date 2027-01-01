import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerPool } from '../entrypoints/offscreen/pool';
import { packStore } from '../entrypoints/providers/tinytranslate/store';
import type { WorkerCommand, WorkerEvent } from '../entrypoints/providers/tinytranslate/types';

const job = (id: string) => ({
    type: 'translate' as const, id, src: 'en', tgt: 'zh', text: id, beam: 1, isHtml: false, ctrlMask: 0,
});

function setup(size: number, threads = 1, failSecond = false) {
    vi.spyOn(packStore, 'getPack').mockImplementation(async file => ({
        file, bytes: new ArrayBuffer(8), rawBytes: 8, updatedAt: 0,
    }));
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
                } else this.reply({ type: 'ready', variant: 'simd' });
            }
            if (cmd.type === 'loadCore') this.reply({ type: 'coreLoaded', ms: 1 });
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
});
