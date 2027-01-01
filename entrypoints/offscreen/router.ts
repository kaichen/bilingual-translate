import type { OffscreenCommand, OffscreenEvent } from '../providers/tinytranslate/types';
import { requiredPacks } from '../providers/tinytranslate/lang';
import { packStore } from '../providers/tinytranslate/store';
import type { WorkerPool } from './pool';
import { TinyTranslateWebGpuRunner } from './webgpu';

type Job = Extract<OffscreenCommand, { type: 'translate' }>;

// 一个 Port 复用一个 GPU 工作区。排队期间的取消不能转成 WASM 重试。
export class InferenceRouter {
    private readonly gpu = new TinyTranslateWebGpuRunner();
    private queue = Promise.resolve();
    private pending = new Set<string>();
    private active?: string;
    private pair = '';
    private available?: Promise<boolean>;

    constructor(private pool: WorkerPool) {}

    run(job: Job): Promise<OffscreenEvent | undefined> {
        if (!job.webGpu || job.beam !== 1 || job.text.length > 520) {
            return this.pool.run(job);
        }
        this.pending.add(job.id);
        const result = this.queue.then(() => this.infer(job));
        this.queue = result.then(() => {}, () => {});
        return result;
    }

    private async infer(job: Job): Promise<OffscreenEvent | undefined> {
        const { id, src, tgt } = job;
        const cancelled = { type: 'cancelled', id } as const;
        try {
            if (!this.pending.has(id)) return cancelled;
            if (await (this.available ??= TinyTranslateWebGpuRunner.isAvailable())) {
                if (!this.pending.has(id)) return cancelled;
                const pair = src + ':' + tgt;
                if (this.pair && this.pair !== pair) this.gpu.dispose();
                if (!this.gpu.hasCore() || this.pair !== pair) {
                    this.pair = '';
                    const packsNeeded = requiredPacks([src], tgt);
                    const [, records] = await Promise.all([
                        this.gpu.init(),
                        packStore.getPacks(packsNeeded.map(p => p.file)),
                    ]);
                    if (!this.pending.has(id)) return cancelled;
                    for (const pack of packsNeeded) {
                        const record = records.get(pack.file);
                        if (!record) throw Error('缺少模型包');
                        if (pack.kind === 'core') this.gpu.loadCore(record.bytes);
                        else this.gpu.loadPack(pack.kind, pack.lang!, record.bytes);
                    }
                    this.pair = pair;
                }
                if (!this.pending.has(id)) return cancelled;
                this.active = id;
                const result = await this.gpu.translate(job);
                if (result.cancelled || !this.pending.has(id)) return cancelled;
                if (result.text.trim()) {
                    const { text, ms, steps } = result;
                    return { type: 'done', backend: 'webgpu', id, text, ms, steps };
                }
            }
        } catch {
            if (!this.pending.has(id)) return cancelled;
            // 编译、加载或设备失败后，本次 Port 余下任务直接使用 Worker。
            if (!this.pair || !this.gpu.hasCore()) {
                this.gpu.dispose();
                this.available = Promise.resolve(false);
            }
        } finally {
            this.active = undefined;
            this.pending.delete(id);
        }
        return this.pool.run(job);
    }

    cancel(id: string) {
        if (!this.pending.delete(id)) this.pool.cancel(id);
        else if (id === this.active) this.gpu.cancel(id);
    }

    dispose() {
        this.pending.clear();
        this.gpu.dispose();
        this.pool.dispose();
    }
}
