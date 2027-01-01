import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TinyTranslateWebGpuRunner } from '@/entrypoints/offscreen/webgpu';
import { parsePack, packWeights } from '@/entrypoints/offscreen/webgpu/ttpack';
import { prepareText, Tokenizer } from '@/entrypoints/offscreen/webgpu/tokenizer';
import { shaders, kernels } from '@/entrypoints/offscreen/webgpu/shaders';

function synthetic() {
    const bytes = new Uint8Array(59 + 8 + 22 + 10);
    bytes.set(new TextEncoder().encode('TTPACK03'));
    bytes.set([1, 3, 0], 8);
    const view = new DataView(bytes.buffer);
    [24576, 256, 640, 1600].forEach((n, i) => view.setUint32(11 + i * 4, n, true));
    [14, 8, 10, 5, 10, 10, 5, 10, 512, 5, 128, 10].forEach((n, i) => view.setUint16(27 + i * 2, n, true));
    bytes[51] = bytes[55] = 1;
    bytes.set([2, 0, 97, 98], 59);
    view.setFloat32(63, -1.5, true);
    bytes.set([1, 0, 119, 3, 16, 0, 1, 0, 0, 0, 16, 0, 0, 0, 10], 67);
    bytes.set([0, 56, 0x10, 0x32, 0x54, 0x76, 0x98, 0xba, 0xdc, 0x7e], 89);
    return bytes;
}

describe('TTPACK03', () => {
    it('解析词表与 Q4G，按低半字节在前核对点积', () => {
        const pack = parsePack(synthetic().buffer);
        expect(pack.pieces).toEqual(['ab']);
        expect(pack.scores[0]).toBe(-1.5);
        const { data, codes } = packWeights(pack.tensors.get('w')!);
        const words = new Uint32Array(data.buffer, codes * 4);
        let sum = 0;
        for (let i = 0; i < 16; i++) sum += (((words[i >> 3] >>> (i % 8 * 4)) & 15) - 7) * data[0] * i;
        expect(sum).toBeCloseTo(140, 6);
    });

    it('还原 Q3 符号位与半整数幅度、Q2 LUT 和分离 scale', () => {
        const shape = { group: 16, rows: 1, cols: 16 };
        const q3 = packWeights({ ...shape, dtype: 4, raw: Uint8Array.of(0, 60, 10, 0, 10, 0, 12, 0) });
        expect(q3.data[0]).toBe(0.5);
        expect(new Uint8Array(q3.data.buffer, 4, 2)).toEqual(Uint8Array.of(0xa6, 0xe2));
        const q2 = packWeights({ ...shape, dtype: 5, raw: Uint8Array.of(0, 56, 0, 60, 228, 0, 0, 0) });
        expect([...q2.data.slice(0, 2)]).toEqual([0.5, 1]);
        expect(new Uint32Array(q2.data.buffer)[2]).toBe(228);
    });

    it('拒绝未知标志、长度溢出和截断', () => {
        for (const offset of [0, 9, 71, 85]) {
            const bytes = synthetic();
            bytes[offset] = 255;
            expect(() => parsePack(bytes.buffer)).toThrow();
        }
        expect(() => parsePack(synthetic().slice(0, -1).buffer)).toThrow();
    });

    const file = '/tmp/tinytranslate-inspect/models/en.ttpack.gz';
    it.skipIf(!existsSync(file))('真实英语包与上游 tokenizer.rs 逐 token 一致', () => {
        const h = parsePack(Uint8Array.from(gunzipSync(readFileSync(file))).buffer);
        const input = '<a0>Hello</a0><nl>　Ａ  B🦊';
        const t = new Tokenizer(h.pieces, h.scores, h.flags);
        expect(t.encode('Hello, world!')).toEqual([13063, 376, 505, 502]);
        expect(t.encode(input)).toEqual([382, 23, 983, 9546, 39, 4, 346, 247, 247, 358, 307, 280, 382, 623, 359, 278, 285, 257]);
        expect(t.decode(t.encode(input))).toBe(input);
        const legacy = new Tokenizer(h.pieces, h.scores, 4);
        expect(legacy.encode(input)).toEqual([382, 23, 983, 9546, 39, 4, 434, 623, 359, 278, 285, 257]);
    });
});

it('Viterbi 按累计分数选词，保留符号、缺字和连续 UTF-8 字节分别处理', () => {
    const pieces = Array<string>(119).fill('');
    pieces[4] = '<nl>';
    pieces.push('▁', 'a', 'b', 'ab', '<0xC3>', '<0xA9>');
    const scores = new Float32Array(pieces.length).fill(-1);
    scores[122] = -3;
    const t = new Tokenizer(pieces, scores, 4);
    expect(t.encode('　ａb<nl>é?')).toEqual([119, 120, 121, 4, 123, 124, 3]);
    expect(t.decode([1, 119, 120, 121, 4, 123, 124, 3, 2])).toBe('ab<nl>é');
    expect(t.encode(' \t ')).toEqual([]);
});

it('批内锚点与换行可逆，拒绝丢失、重复和嵌套槽位', () => {
    const input = '<a href="m0_1">foo</a>\n<a href="2" />';
    const prepared = prepareText(input, true);
    expect(prepared.text).toBe('<a0>foo</a0><nl><u0>');
    expect(prepared.restore(prepared.text)).toBe(input);
    expect(() => prepared.restore('<u0>')).toThrow();
    expect(() => prepared.restore(prepared.text + '<u0>')).toThrow();
    expect(() => prepareText('<a href="1">' + input + '</a>', true)).toThrow();
});

const req = { id: 'a', src: 'en', tgt: 'zh', text: 'Hi', isHtml: false, beam: 1, ctrlMask: 0 };

function mockGPU(fp16: boolean) {
    let lose!: (info: { message: string }) => void;
    const release = vi.fn();
    const device = {
        lost: new Promise<{ message: string }>(resolve => { lose = resolve; }),
        destroy: vi.fn(), addEventListener: vi.fn(),
        createShaderModule: vi.fn(() => ({})),
        createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
        createComputePipelineAsync: vi.fn(async () => ({})),
        createBuffer: () => ({ destroy: release }),
    };
    const requestDevice = vi.fn(async () => device);
    const features = new Set(fp16 ? ['shader-f16'] : []);
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ requestDevice, features }) } });
    return { device, requestDevice, lose, release };
}

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('编译完整图并按设备选择 KV 精度 %s，丢失后释放一次', async fp16 => {
    const { requestDevice, device, lose, release } = mockGPU(fp16);
    const runner = new TinyTranslateWebGpuRunner();
    await runner.init();
    expect(requestDevice).toHaveBeenCalledWith({ requiredFeatures: fp16 ? ['shader-f16'] : [] });
    expect(device.createComputePipelineAsync).toHaveBeenCalledTimes(kernels.length);
    const code = shaders(fp16);
    expect(code.includes('enable f16')).toBe(fp16);
    for (const name of kernels) expect(code).toContain('fn ' + name + '(');
    expect(code).toContain('lm_head_reduce');
    expect(code).toContain('lm_head_final');
    expect(code).toContain('linear_vec');
    expect(code).toContain('s[4u+slot]=tok');
    lose({ message: 'reset' });
    await Promise.resolve();
    await expect(runner.translate(req)).rejects.toThrow('device lost reset');
    runner.dispose();
    expect(release).toHaveBeenCalledTimes(5);
    expect(device.destroy).toHaveBeenCalledTimes(1);
});

it('拒绝不可用设备和 beam，预取消不触发推理', async () => {
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => null } });
    const runner = new TinyTranslateWebGpuRunner();
    expect(await TinyTranslateWebGpuRunner.isAvailable()).toBe(false);
    await expect(runner.init()).rejects.toThrow('adapter');
    runner.cancel('a');
    await expect(runner.translate(req)).resolves.toEqual({ cancelled: true });
    await expect(runner.translate({ ...req, beam: 2 })).rejects.toThrow('beam=1');
});

it('编译失败时销毁设备', async () => {
    const { device } = mockGPU(false);
    device.createComputePipelineAsync.mockRejectedValueOnce(Error('bad shader'));
    await expect(new TinyTranslateWebGpuRunner().init()).rejects.toThrow('bad shader');
    expect(device.destroy).toHaveBeenCalledOnce();
});

const models = '/tmp/tinytranslate-inspect/models/';
const files = ['core', 'en', 'en_in', 'zh', 'zh_out'];
it.skipIf(!files.every(f => existsSync(models + f + '.ttpack.gz')))('加载真实五包，首步 K=8 展开一次提交、只复制 32B，等待回读时可取消', async () => {
    const { device } = mockGPU(true);
    const submit = vi.fn(), copy = vi.fn(), dispatch = vi.fn();
    const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups: dispatch, end() {} };
    const encoder = { beginComputePass: () => pass, copyBufferToBuffer: copy, finish: () => ({}) };
    Object.assign(device, {
        queue: { writeBuffer() {}, submit },
        createCommandEncoder: () => encoder,
        createBindGroup: () => ({}),
        createBuffer: () => ({
            destroy() {}, async mapAsync() {}, unmap() {}, getMappedRange: () => new ArrayBuffer(32),
        }),
    });
    const runner = new TinyTranslateWebGpuRunner();
    await runner.init();
    try {
        for (const file of files) {
            const data = Uint8Array.from(gunzipSync(readFileSync(models + file + '.ttpack.gz'))).buffer;
            if (file === 'core') runner.loadCore(data);
            else runner.loadPack(file.endsWith('_in') ? 'in' : file.endsWith('_out') ? 'out' : 'lang', file.slice(0, 2), data);
        }
        const task = runner.translate(req);
        runner.cancel(req.id);
        await expect(task).resolves.toEqual({ cancelled: true });
        expect(submit).toHaveBeenCalledOnce();
        expect(copy).toHaveBeenCalledOnce();
        expect(copy).toHaveBeenCalledWith(expect.anything(), 16, expect.anything(), 0, 32);
        expect(dispatch.mock.calls[0]).toEqual([1, 3]);
    } finally {
        runner.dispose();
    }
});
