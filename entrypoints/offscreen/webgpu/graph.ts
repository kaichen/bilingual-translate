import { packWeights, parsePack } from './ttpack';
import { Tokenizer } from './tokenizer';
import type { kernels } from './shaders';
import { COPY_DST, STORAGE, type Buffer, type Device } from './types';

interface Weight {
    buffer: Buffer;
    offset: number;
    args: number[];
}

export function upload(device: Device, buf: ArrayBuffer, kind: number, lang: string) {
    const h = parsePack(buf);
    // 仅接受当前发布的 14+8 层架构。其他形状不能复用下方的工作区和 shader。
    if (h.lang !== lang || h.kind !== kind || (h.flags & 3) !== 3 || h.vocab !== 24576 ||
        h.emb !== 256 || h.dim !== 640 || h.ff !== 1600 || h.enc !== 14 || h.dec !== 8 ||
        h.sharedEnc !== 10 || h.sharedDec !== 5 || h.heads !== 10 || h.encKV !== 10 ||
        h.decKV !== 5 || h.crossKV !== 10 || h.limit !== 512 || h.taps !== 5 ||
        h.rank !== 128 || h.bits !== 10 || (kind === 4 && h.pieces.length !== h.vocab)) {
        throw Error('WebGPU 不支持该模型布局或语言包不匹配');
    }
    const tokenizer = kind === 4 ? new Tokenizer(h.pieces, h.scores, h.flags) : undefined;
    const tensors = new Map<string, Weight>();
    let size = 0;
    for (const { rows, cols, dtype, group } of h.tensors.values()) {
        const n = rows * cols;
        size += dtype < 2 ? n : n / group + (dtype === 5 ? 1 + n / 16 : n / (dtype === 2 ? 4 : 8));
    }
    if (!size || size > 32 * 1024 ** 2) throw Error('WebGPU 权重大小异常');
    const buffer = device.createBuffer({ size: size * 4, usage: STORAGE | COPY_DST });
    try {
        let offset = 0;
        for (const [name, tensor] of h.tensors) {
            const { data, mode, codes } = packWeights(tensor);
            const { group, rows, cols } = tensor;
            device.queue.writeBuffer(buffer, offset * 4, data);
            tensors.set(name, { buffer, offset, args: [offset, offset + codes, mode, group, rows, cols] });
            offset += data.length;
        }
        return { buffer, tensors, tokenizer };
    } catch (error) {
        buffer.destroy();
        throw error;
    }
}

export type Pack = ReturnType<typeof upload>;
export type Kernel = typeof kernels[number];
export interface Op { kernel: Kernel; buffer: Buffer; x: number; y: number; params: number[] }

// 工作区以 f32 元素为单位；编码结束后解码器复用同一片激活内存。
const plane = 512 * 640;
const X = 0, H = plane, Q = 2 * plane, K = 3 * plane, V = 4 * plane, A = 5 * plane;
const F = 6 * plane, taps = 9 * plane;
export const activationSize = taps + 5 * plane;
// K 和 V 各有一份临时编码缓存、八份 cross 缓存和八份半宽的 self 缓存。
const stride = 13 * plane;
export const cacheSize = stride * 2;

function get(pack: Pack, name: string, rows: number, cols: number): Weight {
    const w = pack.tensors.get(name);
    if (!w || w.args[4] !== rows || w.args[5] !== cols || ((rows === 1 || !name.endsWith('.weight')) && w.args[2])) {
        throw Error('缺失或不兼容的张量 ' + name);
    }
    return w;
}

export function graph(core: Pack, src: Pack, input: Pack, tgt: Pack, output: Pack, len: number, mask: number) {
    const ops: Op[] = [];
    function run(kernel: Kernel, w: Weight, x: number, params: number[], y = 1) {
        ops.push({ kernel, buffer: w.buffer, x, y, params });
    }
    let rows = len;
    function linear(w: Weight, from: number, to: number, epilogue = 0) {
        run('linear', w, w.args[4] / 8, [...w.args, from, to, epilogue, rows], Math.ceil(rows / 4));
    }
    function embed(pack: Pack, start: number) {
        const w = get(pack, 'token_emb.weight', 24576, 256);
        run('embed', w, 1, [...w.args, H, start], rows);
        linear(get(pack, 'emb_in_proj.weight', 640, 256), H, X, 2);
    }
    function norm(w: Weight, to = H) {
        run('norm', w, rows, [w.offset, X, to, 640]);
    }
    function cache(pack: Pack, prefix: string, heads: number, base: number, decode: boolean, rope: boolean) {
        const dim = heads * 64;
        linear(get(pack, prefix + '.k_proj.weight', dim, 640), H, K);
        linear(get(pack, prefix + '.v_proj.weight', dim, 640), H, V);
        const w = get(pack, prefix + '.k_norm.weight', 1, 64);
        run('norm', w, rows * heads, [w.offset, K, base, 64, heads, +decode, +rope, 1, 512, stride, V]);
    }
    const crossBase = (i: number) => (1 + i) * plane;
    function layer(dec: boolean, i: number) {
        const name = dec ? 'dec' : 'enc';
        const lang = dec ? output : input;
        const shared = dec ? i < 5 : i >= 4;
        const si = dec ? i : i - 4;
        const pack = shared ? core : lang;
        const prefix = name + '_layers.' + i;
        function pre(index: number) {
            const key = shared ? name + '_lang_norms.' + si + '.' + index : prefix + '.norm' + (index + 1);
            norm(get(lang, key + '.weight', 1, 640));
        }
        function attend(cross: boolean) {
            pre(+cross);
            const key = prefix + (cross ? '.cross_attn' : '.self_attn');
            const heads = dec && !cross ? 5 : 10;
            const base = cross ? crossBase(i) : dec ? 9 * plane + i * plane / 2 : 0;
            if (!cross) cache(pack, key, heads, base, dec, true);
            linear(get(pack, key + '.q_proj.weight', 640, 640), H, Q);
            const q = get(pack, key + '.q_norm.weight', 1, 64);
            // K 已写入缓存，复用其空间存放归一化后的 Q，避免原地写入竞争。
            run('norm', q, rows * 10, [q.offset, Q, K, 64, 10, +dec, +!cross, 0]);
            run('attention', q, rows * 10, [K, A, base, 10 / heads, dec && !cross ? 0 : len, 512, stride]);
            linear(get(pack, key + '.o_proj.weight', 640, 640), A, X, 1);
        }
        attend(false);
        if (dec) attend(true);
        pre(dec ? 2 : 1);
        linear(get(pack, prefix + '.ffn.w_gate.weight', 1600, 640), H, F);
        linear(get(pack, prefix + '.ffn.w_up.weight', 1600, 640), H, F, 4);
        linear(get(pack, prefix + '.ffn.w_down.weight', 640, 1600), F, X, 1);
        if (shared) {
            const key = name + '_lang_loras.' + si;
            norm(get(lang, key + '.norm.weight', 1, 640));
            linear(get(lang, key + '.down.weight', 128, 640), H, F, 3);
            linear(get(lang, key + '.up.weight', 640, 128), F, X, 1);
        }
    }
    embed(src, 2);
    let tap = 0;
    for (let i = 0; i < 14; i++) {
        layer(false, i);
        if (i + 1 === Math.floor((tap + 1) * 14 / 5)) {
            norm(get(input, 'enc_final_norm.weight', 1, 640), taps + tap++ * plane);
        }
    }
    const depth = get(output, 'depth_logits', 8, 5);
    for (let i = 0; i < 8; i++) {
        run('mix', depth, rows * 10, [depth.offset + i * 5, taps, H, plane]);
        cache(i < 5 ? core : output, 'dec_layers.' + i + '.cross_attn', 10, crossBase(i), false, false);
    }
    const decodeStart = ops.length;
    rows = 1;
    embed(tgt, 1);
    function steer(i: number, to: number) {
        if (!mask) return;
        const w = i < 0 ? get(output, 'dec_ctrl_emb', 10, 640) : get(output, 'dec_ctrl_layer_emb', 80, 640);
        run('control', w, 10, [w.offset + Math.max(i, 0) * 6400, to, mask]);
    }
    for (let i = 0; i < 8; i++) {
        steer(i - 1, X);
        layer(true, i);
    }
    norm(get(output, 'dec_final_norm.weight', 1, 640));
    steer(7, H);
    linear(get(output, 'emb_out_proj.weight', 256, 640), H, X);
    const head = get(tgt, 'token_emb.weight', 24576, 256);
    linear(head, X, H);
    run('argmax', head, 1, [H, 24576]);
    return { ops, decodeStart };
}
