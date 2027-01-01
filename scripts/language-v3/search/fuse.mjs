// 特征空间一致时合并训练权重，输出单份量化表，不增加运行时查表成本。
import { SIZE as size } from './chargram.mjs';
export function fuse(ml, first, second, factor) {
    if (ml.length !== size * 2 + 16 || first.length !== size * 2 || second.length !== size * 2 || !Number.isFinite(factor) || factor < 0)
        throw new Error('无效融合参数');
    const output = Buffer.alloc(size * 2 + 16);
    const a = new Int8Array(first.buffer, first.byteOffset, first.byteLength), b = new Int8Array(second.buffer, second.byteOffset, second.byteLength);
    for (let pair = 0; pair < 2; pair++) {
        const values = new Float32Array(size), scale = ml.readFloatLE(size * 2 + pair * 4);
        let max = 0;
        for (let i = 0; i < size; i++) {
            const j = pair * size + i;
            values[i] = ml.readInt8(j) * scale + factor * (a[j] + b[j]) / 32;
            max = Math.max(max, Math.abs(values[i]));
        }
        const quant = max / 127;
        for (let i = 0; i < size; i++)
            output.writeInt8(Math.max(-127, Math.min(127, Math.round(values[i] / quant))), pair * size + i);
        output.writeFloatLE(quant, size * 2 + pair * 4);
        output.writeFloatLE(ml.readFloatLE(size * 2 + 8 + pair * 4), size * 2 + 8 + pair * 4);
    }
    return output;
}
if (import.meta.main) {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const root = '.agents/out/language-v3/search/', k = Number(process.argv[2] ?? 2), media = process.argv.includes('--media');
    const suffix = media ? '-media' : '';
    writeFileSync(root + 'nonlatin-fused' + suffix + '.bin', fuse(readFileSync(root + 'nonlatin-ml' + suffix + '.bin'), readFileSync(root + 'ngram3-' + (media ? 'media' : 'train') + '.bin'), readFileSync(root + 'ngram3-freq.bin'), k));
    console.log('已写入非拉丁融合表');
}
