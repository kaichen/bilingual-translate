import { activationSize, cacheSize, graph, upload, type Kernel, type Pack } from './graph';
import { kernels, shaders } from './shaders';
import { adapter, COPY_DST, COPY_SRC, MAP_READ, STORAGE, type Buffer, type Device } from './types';
import { prepareText } from './tokenizer';
import type { TinyTranslateWasmRunner } from '../worker';

type Request = Parameters<TinyTranslateWasmRunner['translate']>[0];
type Result = ReturnType<TinyTranslateWasmRunner['translate']>;

function workspace(d: Device, fp16: boolean) {
    const make = (size: number, usage = STORAGE) => d.createBuffer({ size, usage });
    return {
        params: make(512 * 256, STORAGE | COPY_DST),
        activations: make(activationSize * 4),
        cache: make(cacheSize * (fp16 ? 2 : 4)),
        state: make(514 * 4, STORAGE | COPY_DST | COPY_SRC),
        token: make(4, MAP_READ | COPY_DST),
    };
}

/** 串行 greedy 快路径。beam > 1、长文本和不支持的实体协议由调用方交回 WASM。 */
export class TinyTranslateWebGpuRunner {
    private device?: Device;
    private layout?: object;
    private buffers?: ReturnType<typeof workspace>;
    private readonly pipelines = new Map<Kernel, object>();
    private readonly packs = new Map<string, Pack>();
    private readonly cancelled = new Set<string>();
    private busy = false;
    private epoch = 0;
    private failure = 'WebGPU 未初始化';

    static async isAvailable() {
        try { return !!(await adapter()); } catch { return false; }
    }

    async init() {
        if (this.buffers) return;
        if (this.device) throw Error('WebGPU 正在初始化');
        const epoch = ++this.epoch;
        const gpu = await adapter();
        if (!gpu) throw Error('WebGPU adapter 不可用');
        const fp16 = gpu.features.has('shader-f16');
        const d = await gpu.requestDevice({ requiredFeatures: fp16 ? ['shader-f16'] : [] });
        if (epoch !== this.epoch) {
            d.destroy();
            throw Error('WebGPU 初始化已取消');
        }
        this.device = d;
        const fail = (message: string) => {
            if (this.device === d) {
                this.dispose();
                this.failure = 'WebGPU ' + message;
            }
        };
        void d.lost.then(info => fail('device lost ' + info.message));
        d.addEventListener('uncapturederror', event => fail(event.error.message));
        try {
            const module = d.createShaderModule({ code: shaders(fp16) });
            this.layout = d.createBindGroupLayout({
                entries: [0, 1, 2, 3, 4].map(binding => ({
                    binding, visibility: 4,
                    buffer: { type: binding < 2 ? 'read-only-storage' : 'storage', hasDynamicOffset: binding === 0 },
                })),
            });
            const layout = d.createPipelineLayout({ bindGroupLayouts: [this.layout] });
            const compiled = await Promise.all(kernels.map(entryPoint =>
                d.createComputePipelineAsync({ layout, compute: { module, entryPoint } })));
            if (this.device !== d) throw Error(this.failure);
            kernels.forEach((key, i) => this.pipelines.set(key, compiled[i]));
            this.buffers = workspace(d, fp16);
        } catch (error) {
            fail(String(error));
            throw error;
        }
    }

    hasCore() { return this.packs.has('core'); }

    private ready() {
        if (!this.device || !this.buffers) throw Error(this.failure);
        if (this.busy) throw Error('WebGPU Runner 正忙');
        return this.device;
    }

    loadCore(buf: ArrayBuffer) {
        if (this.hasCore()) return 0;
        const start = performance.now();
        this.packs.set('core', upload(this.ready(), buf, 1, ''));
        return performance.now() - start;
    }

    loadPack(kind: 'lang' | 'in' | 'out', lang: string, buf: ArrayBuffer) {
        const key = kind + ':' + lang;
        const next = upload(this.ready(), buf, { lang: 4, in: 2, out: 3 }[kind], lang);
        this.packs.get(key)?.buffer.destroy();
        this.packs.set(key, next);
    }

    cancel(id: string) { this.cancelled.add(id); }

    async translate(req: Request): Result {
        if (this.cancelled.delete(req.id)) return { cancelled: true };
        if (req.beam !== 1) throw Error('WebGPU 仅支持 beam=1，请回退 WASM');
        const d = this.ready();
        const b = this.buffers!;
        const pack = (name: string) => {
            const value = this.packs.get(name);
            if (!value) throw Error('缺少模型包 ' + name);
            return value;
        };
        const src = pack('lang:' + req.src), tgt = pack('lang:' + req.tgt);
        const start = performance.now();
        if (Array.from(req.text).length > 520) throw Error('WebGPU 需要 WASM 分块');
        const variant = (req.ctrlMask >> 7) & 7;
        if ((variant === 1 && ['en', 'sr', 'uz'].includes(req.tgt)) || (variant === 2 && req.tgt === 'de')) {
            throw Error('该文字变体需要 WASM 后处理');
        }
        const { text, restore } = prepareText(req.text, req.isHtml);
        if (!text.trim()) return { cancelled: false, text: req.text, ms: 0, steps: 0 };
        for (const ch of text) {
            if (!src.tokenizer!.hasChar(ch) || (!tgt.tokenizer!.hasChar(ch) && !/[\p{L}\p{N}\p{P}]/u.test(ch))) {
                throw Error('WebGPU 需要 WASM 保护词表外字符');
            }
        }
        const ids = [1, ...src.tokenizer!.encode(text), 2];
        if (ids.length > 482) throw Error('WebGPU 需要 WASM 分块');
        const { ops, decodeStart } = graph(pack('core'), src, pack('in:' + req.src), tgt,
            pack('out:' + req.tgt), ids.length, req.ctrlMask);
        const groups = new Map<Buffer, object>();
        const params = new Uint32Array(ops.length * 64);
        const commands = ops.map(({ kernel, buffer, x, y, params: values }, i) => {
            params.set(values, i * 64);
            if (!groups.has(buffer)) {
                groups.set(buffer, d.createBindGroup({
                    layout: this.layout,
                    entries: [b.params, buffer, b.activations, b.cache, b.state].map((resource, binding) => ({
                        binding, resource: { buffer: resource, size: binding ? undefined : 256 },
                    })),
                }));
            }
            return { pipeline: this.pipelines.get(kernel)!, group: groups.get(buffer)!, offsets: [i * 256], x, y };
        });
        const output: number[] = [];
        this.busy = true;
        try {
            d.queue.writeBuffer(b.params, 0, params);
            d.queue.writeBuffer(b.state, 0, new Uint32Array([0, 1, ...ids]));
            const budget = Math.min(512, Math.max(64, Math.floor(ids.length * 2.2) + 32));
            for (let step = 0; step < budget; step++) {
                const encoder = d.createCommandEncoder();
                const pass = encoder.beginComputePass();
                for (let i = step ? decodeStart : 0; i < commands.length; i++) {
                    const op = commands[i];
                    pass.setPipeline(op.pipeline);
                    pass.setBindGroup(0, op.group, op.offsets);
                    pass.dispatchWorkgroups(op.x, op.y);
                }
                pass.end();
                encoder.copyBufferToBuffer(b.state, 4, b.token, 0, 4);
                d.queue.submit([encoder.finish()]);
                await b.token.mapAsync(MAP_READ);
                const token = new Uint32Array(b.token.getMappedRange())[0];
                b.token.unmap();
                if (this.device !== d) throw Error(this.failure);
                if (this.cancelled.delete(req.id)) return { cancelled: true };
                if (token === 2) break;
                if (!token || token >= 24576) throw Error('WebGPU 输出 token 无效');
                output.push(token);
            }
        } catch (error) {
            if (this.device === d) this.dispose();
            throw error;
        } finally {
            this.busy = false;
        }
        const result = restore(tgt.tokenizer!.decode(output));
        return { cancelled: false, text: result, ms: performance.now() - start, steps: output.length + 1 };
    }

    dispose() {
        this.epoch++;
        const device = this.device;
        this.device = undefined;
        for (const pack of this.packs.values()) pack.buffer.destroy();
        for (const buffer of Object.values(this.buffers ?? {})) buffer.destroy();
        this.buffers = undefined;
        this.layout = undefined;
        this.packs.clear();
        this.cancelled.clear();
        this.pipelines.clear();
        device?.destroy();
    }
}
