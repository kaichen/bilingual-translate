import {
    activationSize,
    buildDecodeGraph,
    buildEncodeGraph,
    cacheSize,
    MAX_DECODE_CHUNK,
    upload,
    type Kernel,
    type Pack,
} from './graph';
import { kernels, shaders } from './shaders';
import { adapter, COPY_DST, COPY_SRC, MAP_READ, STORAGE, type Buffer, type Device } from './types';
import { prepareText } from './tokenizer';
import type { TinyTranslateWasmRunner } from '../worker';

type Request = Parameters<TinyTranslateWasmRunner['translate']>[0];
type Result = ReturnType<TinyTranslateWasmRunner['translate']>;

interface EncodedCommand {
    pipeline: object;
    group: object;
    offsets: [number];
    x: number;
    y: number;
}

interface CachedDecodePlan {
    paramsBuf: Buffer;
    bodyCommands: EncodedCommand[];
    slotFinalCommands: EncodedCommand[];
}

function workspace(d: Device, fp16: boolean) {
    const make = (size: number, usage = STORAGE) => d.createBuffer({ size, usage });
    return {
        params: make(512 * 256, STORAGE | COPY_DST),
        activations: make(activationSize * 4),
        cache: make(cacheSize * (fp16 ? 2 : 4)),
        state: make(544 * 4, STORAGE | COPY_DST | COPY_SRC),
        token: make(MAX_DECODE_CHUNK * 4, MAP_READ | COPY_DST),
    };
}

function repeatingIdsTail(ids: number[]): boolean {
    if (ids.length < 40) return false;
    const maxW = Math.min(24, Math.floor(ids.length / 6));
    for (let w = 1; w <= maxW; w++) {
        const count = Math.max(6, Math.ceil(32 / w));
        const need = w * count;
        if (ids.length < need) continue;
        const start = ids.length - need;
        const unitStart = ids.length - w;
        let same = true;
        for (let i = start; i < unitStart && same; i++) {
            if (ids[i] !== ids[unitStart + ((i - start) % w)]) same = false;
        }
        if (same) return true;
    }
    return false;
}

/** 串行 greedy 快路径：K=8 步展开推测解码 + 静态解码图缓存 + 融合 lm_head。 */
export class TinyTranslateWebGpuRunner {
    private device?: Device;
    private layout?: object;
    private buffers?: ReturnType<typeof workspace>;
    private readonly pipelines = new Map<Kernel, object>();
    private readonly packs = new Map<string, Pack>();
    private readonly decodeCache = new Map<string, CachedDecodePlan>();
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

    private clearDecodeCache() {
        for (const cached of this.decodeCache.values()) cached.paramsBuf.destroy();
        this.decodeCache.clear();
    }

    loadCore(buf: ArrayBuffer) {
        if (this.hasCore()) return 0;
        const start = performance.now();
        this.clearDecodeCache();
        this.packs.set('core', upload(this.ready(), buf, 1, ''));
        return performance.now() - start;
    }

    loadPack(kind: 'lang' | 'in' | 'out', lang: string, buf: ArrayBuffer) {
        const key = kind + ':' + lang;
        const next = upload(this.ready(), buf, { lang: 4, in: 2, out: 3 }[kind], lang);
        this.clearDecodeCache();
        this.packs.get(key)?.buffer.destroy();
        this.packs.set(key, next);
    }

    cancel(id: string) { this.cancelled.add(id); }

    private getDecodePlan(core: Pack, tgt: Pack, output: Pack, cacheKey: string, ctrlMask: number): CachedDecodePlan {
        const hit = this.decodeCache.get(cacheKey);
        if (hit) return hit;
        const d = this.device!;
        const b = this.buffers!;
        const { bodyOps, slotFinalOps } = buildDecodeGraph(core, tgt, output, ctrlMask);
        const totalOps = bodyOps.length + slotFinalOps.length;
        const params = new Uint32Array(totalOps * 64);
        const paramsBuf = d.createBuffer({ size: totalOps * 256, usage: STORAGE | COPY_DST });
        const groups = new Map<Buffer, object>();
        const bindFor = (wBuf: Buffer) => {
            let group = groups.get(wBuf);
            if (!group) {
                group = d.createBindGroup({
                    layout: this.layout,
                    entries: [paramsBuf, wBuf, b.activations, b.cache, b.state].map((resource, binding) => ({
                        binding, resource: { buffer: resource, size: binding ? undefined : 256 },
                    })),
                });
                groups.set(wBuf, group);
            }
            return group;
        };
        const bodyCommands: EncodedCommand[] = bodyOps.map(({ kernel, buffer, x, y, params: values }, i) => {
            params.set(values, i * 64);
            return { pipeline: this.pipelines.get(kernel)!, group: bindFor(buffer), offsets: [i * 256], x, y };
        });
        const slotFinalCommands: EncodedCommand[] = slotFinalOps.map(({ kernel, buffer, x, y, params: values }, idx) => {
            const i = bodyOps.length + idx;
            params.set(values, i * 64);
            return { pipeline: this.pipelines.get(kernel)!, group: bindFor(buffer), offsets: [i * 256], x, y };
        });
        d.queue.writeBuffer(paramsBuf, 0, params);
        const plan = { paramsBuf, bodyCommands, slotFinalCommands };
        this.decodeCache.set(cacheKey, plan);
        return plan;
    }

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
        const core = pack('core');
        const src = pack('lang:' + req.src), tgt = pack('lang:' + req.tgt);
        const input = pack('in:' + req.src), output = pack('out:' + req.tgt);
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

        const encOps = buildEncodeGraph(core, src, input, output, ids.length);
        const encParams = new Uint32Array(encOps.length * 64);
        const encGroups = new Map<Buffer, object>();
        const encCommands: EncodedCommand[] = encOps.map(({ kernel, buffer, x, y, params: values }, i) => {
            encParams.set(values, i * 64);
            let group = encGroups.get(buffer);
            if (!group) {
                group = d.createBindGroup({
                    layout: this.layout,
                    entries: [b.params, buffer, b.activations, b.cache, b.state].map((resource, binding) => ({
                        binding, resource: { buffer: resource, size: binding ? undefined : 256 },
                    })),
                });
                encGroups.set(buffer, group);
            }
            return { pipeline: this.pipelines.get(kernel)!, group, offsets: [i * 256], x, y };
        });

        const decodePlan = this.getDecodePlan(core, tgt, output, `${req.src}:${req.tgt}:${req.ctrlMask}`, req.ctrlMask);
        const tokens: number[] = [];
        this.busy = true;
        try {
            const initState = new Uint32Array(16 + ids.length);
            initState[0] = 0; // pos
            initState[1] = 1; // BOS token
            initState[2] = ids.length; // src_len
            initState[3] = 0; // done_flag
            initState.set(ids, 16);
            d.queue.writeBuffer(b.params, 0, encParams);
            d.queue.writeBuffer(b.state, 0, initState);

            const budget = Math.min(512, Math.max(64, Math.floor(ids.length * 2.2) + 32));
            let emitted = 0;
            let done = false;
            while (emitted < budget && !done) {
                const chunk = Math.min(MAX_DECODE_CHUNK, budget - emitted);
                const encoder = d.createCommandEncoder();
                const pass = encoder.beginComputePass();
                if (emitted === 0) {
                    for (const op of encCommands) {
                        pass.setPipeline(op.pipeline);
                        pass.setBindGroup(0, op.group, op.offsets);
                        pass.dispatchWorkgroups(op.x, op.y);
                    }
                }
                for (let slot = 0; slot < chunk; slot++) {
                    for (const op of decodePlan.bodyCommands) {
                        pass.setPipeline(op.pipeline);
                        pass.setBindGroup(0, op.group, op.offsets);
                        pass.dispatchWorkgroups(op.x, op.y);
                    }
                    const fin = decodePlan.slotFinalCommands[slot];
                    pass.setPipeline(fin.pipeline);
                    pass.setBindGroup(0, fin.group, fin.offsets);
                    pass.dispatchWorkgroups(fin.x, fin.y);
                }
                pass.end();
                encoder.copyBufferToBuffer(b.state, 16, b.token, 0, chunk * 4);
                d.queue.submit([encoder.finish()]);
                await b.token.mapAsync(MAP_READ);
                const batch = new Uint32Array(b.token.getMappedRange(), 0, chunk).slice();
                b.token.unmap();
                if (this.device !== d) throw Error(this.failure);
                if (this.cancelled.delete(req.id)) return { cancelled: true };
                for (let i = 0; i < chunk; i++) {
                    const token = batch[i];
                    if (token === 2) { done = true; break; }
                    if (!token || token >= 24576) throw Error('WebGPU 输出 token 无效');
                    tokens.push(token);
                }
                emitted += chunk;
                if (!done && repeatingIdsTail(tokens)) {
                    throw Error('TinyTranslate 检测到异常复读，已停止翻译');
                }
            }
        } catch (error) {
            if (this.device === d) this.dispose();
            throw error;
        } finally {
            this.busy = false;
        }
        const result = restore(tgt.tokenizer!.decode(tokens));
        return { cancelled: false, text: result, ms: performance.now() - start, steps: tokens.length + 1 };
    }

    dispose() {
        this.epoch++;
        const device = this.device;
        this.device = undefined;
        this.clearDecodeCache();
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
