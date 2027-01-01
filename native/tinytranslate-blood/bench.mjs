// 端到端正确性与 ABBA 性能基准：Blood WASM vs Rust WASM（relaxed / simd / scalar）
// 用法：node native/tinytranslate-blood/bench.mjs [models-dir]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const modelsDir = process.argv.slice(2).find(a => !a.startsWith('--')) || '/tmp/bt-blood-models';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const CASES = [
    { name: 'short_en', isHtml: false, text: 'Hello, world! This is a local translation benchmark.' },
    { name: 'batch4_nl', isHtml: false, text: 'Line one introduces the feature.\nLine two explains speed.\nLine three verifies formatting.\nLine four closes the note.' },
    { name: 'medium_para', isHtml: false, text: 'Modern web browsers increasingly run complex machine learning models directly on the user device, preserving privacy while eliminating network round trips and server inference costs.' },
    { name: 'long_para', isHtml: false, text: 'WebAssembly SIMD allows portable vector execution across desktop and mobile CPUs, while WebGPU unlocks massively parallel matrix multiplication for autoregressive decoding. By combining compact quantized weights with fused kernels, a small browser extension can deliver real-time bilingual translation for long technical articles, documentation pages, and live video subtitles with low memory overhead.' },
    { name: 'html_anchor', isHtml: true, text: 'Read the <a href="0">official documentation</a> for more details.' },
];

const packs = {
    core: fs.readFileSync(path.join(modelsDir, 'core.ttpack')),
    en: fs.readFileSync(path.join(modelsDir, 'en.ttpack')),
    en_in: fs.readFileSync(path.join(modelsDir, 'en_in.ttpack')),
    zh: fs.readFileSync(path.join(modelsDir, 'zh.ttpack')),
    zh_out: fs.readFileSync(path.join(modelsDir, 'zh_out.ttpack')),
};

function median(arr) {
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function gzipSize(filePath) {
    return execFileSync('gzip', ['-9', '-n', '-c', filePath], { maxBuffer: 16 * 1024 * 1024 }).length;
}

function loadBloodWasm(wasmPath) {
    const bytes = fs.readFileSync(wasmPath);
    const mod = new WebAssembly.Module(bytes);
    const imports = WebAssembly.Module.imports(mod);
    const inst = new WebAssembly.Instance(mod, {});
    const e = inst.exports;
    if (e.__wasm_call_ctors) e.__wasm_call_ctors();

    const put = (u8) => {
        const ptr = e.blood_alloc(u8.length || 1, 16) >>> 0;
        if (!ptr) throw new Error(`blood_alloc failed for ${u8.length}`);
        new Uint8Array(e.memory.buffer).set(u8, ptr);
        return [ptr, u8.length];
    };
    const free = ([ptr, len]) => {
        if (ptr) e.blood_free(ptr, len || 1);
    };
    const readCStr = (ptr) => {
        const mem = new Uint8Array(e.memory.buffer);
        let end = ptr;
        while (end < mem.length && mem[end] !== 0) end++;
        return decoder.decode(mem.subarray(ptr, end));
    };

    const tCore0 = performance.now();
    const coreBuf = put(packs.core);
    const errBuf = [e.blood_alloc(256, 16) >>> 0, 256];
    const coreH = e.tinytranslate_core_load(coreBuf[0], coreBuf[1], errBuf[0], errBuf[1]);
    free(coreBuf);
    if (!coreH) throw new Error('Blood core load failed: ' + readCStr(errBuf[0]));
    const coreLoadMs = performance.now() - tCore0;

    const tPair0 = performance.now();
    const bEn = put(packs.en);
    const bEnIn = put(packs.en_in);
    const bZh = put(packs.zh);
    const bZhOut = put(packs.zh_out);
    const trH = e.tinytranslate_load(coreH, bEn[0], bEn[1], bEnIn[0], bEnIn[1], bZh[0], bZh[1], bZhOut[0], bZhOut[1], errBuf[0], errBuf[1]);
    free(bEn); free(bEnIn); free(bZh); free(bZhOut);
    if (!trH) throw new Error('Blood pair load failed: ' + readCStr(errBuf[0]));
    free(errBuf);
    const pairLoadMs = performance.now() - tPair0;

    return {
        rawBytes: bytes.length,
        gzipBytes: gzipSize(wasmPath),
        importsCount: imports.length,
        coreLoadMs,
        pairLoadMs,
        run(c) {
            const inBytes = encoder.encode(c.text);
            const inBuf = put(inBytes);
            const ts = performance.now();
            const sH = e.tinytranslate_stream_new(trH, inBuf[0], inBuf[1], c.isHtml ? 1 : 0, 1, 0);
            if (!sH) { free(inBuf); throw new Error('Blood stream_new failed'); }
            const encMs = performance.now() - ts;
            const td = performance.now();
            while (e.tinytranslate_stream_step_n(sH, 16) > 0) {}
            const decMs = performance.now() - td;
            const totalMs = performance.now() - ts;
            const toks = e.tinytranslate_stream_tokens(sH) >>> 0;
            const outLen = e.tinytranslate_stream_result_len(sH) >>> 0;
            const outPtr = e.blood_alloc(outLen || 1, 16) >>> 0;
            const copied = e.tinytranslate_stream_result_copy(sH, outPtr, outLen) >>> 0;
            const text = decoder.decode(new Uint8Array(e.memory.buffer).subarray(outPtr, outPtr + copied));
            e.blood_free(outPtr, outLen || 1);
            e.tinytranslate_stream_free(sH);
            free(inBuf);
            return { encMs, decMs, totalMs, toks, text };
        },
        dispose() {
            e.tinytranslate_free(trH);
            e.tinytranslate_core_free(coreH);
        },
    };
}

function loadRustWasm(wasmPath) {
    const bytes = fs.readFileSync(wasmPath);
    const mod = new WebAssembly.Module(bytes);
    const imports = WebAssembly.Module.imports(mod);
    const inst = new WebAssembly.Instance(mod, {});
    const e = inst.exports;

    const put = (u8) => {
        const ptr = e.tinytranslate_alloc(u8.length) >>> 0;
        new Uint8Array(e.memory.buffer).set(u8, ptr);
        return [ptr, u8.length];
    };
    const free = ([ptr, len]) => {
        if (ptr) e.tinytranslate_dealloc(ptr, len);
    };
    const readCStr = (ptr) => {
        if (!ptr) return '';
        const mem = new Uint8Array(e.memory.buffer);
        let end = ptr;
        while (end < mem.length && mem[end] !== 0) end++;
        return decoder.decode(mem.subarray(ptr, end));
    };

    const tCore0 = performance.now();
    const coreBuf = put(packs.core);
    const errPtr = e.tinytranslate_alloc(256) >>> 0;
    const coreH = e.tinytranslate_core_load(coreBuf[0], coreBuf[1], errPtr, 256) >>> 0;
    free(coreBuf);
    if (!coreH) throw new Error('Rust core load failed: ' + readCStr(errPtr));
    const coreLoadMs = performance.now() - tCore0;

    const tPair0 = performance.now();
    const bEn = put(packs.en);
    const bEnIn = put(packs.en_in);
    const bZh = put(packs.zh);
    const bZhOut = put(packs.zh_out);
    const trH = e.tinytranslate_load(coreH, bEn[0], bEn[1], bEnIn[0], bEnIn[1], bZh[0], bZh[1], bZhOut[0], bZhOut[1], errPtr, 256) >>> 0;
    free(bEn); free(bEnIn); free(bZh); free(bZhOut);
    if (!trH) throw new Error('Rust pair load failed: ' + readCStr(errPtr));
    e.tinytranslate_dealloc(errPtr, 256);
    const pairLoadMs = performance.now() - tPair0;

    return {
        rawBytes: bytes.length,
        gzipBytes: gzipSize(wasmPath),
        importsCount: imports.length,
        coreLoadMs,
        pairLoadMs,
        run(c, stepBatch = 16) {
            const inBytes = encoder.encode(c.text);
            const inBuf = put(inBytes);
            const ts = performance.now();
            const sH = e.tinytranslate_stream_new(trH, inBuf[0], inBuf[1], c.isHtml ? 1 : 0, 1, 0) >>> 0;
            if (!sH) { free(inBuf); throw new Error('Rust stream_new failed'); }
            const encMs = performance.now() - ts;
            let toks = 0;
            const td = performance.now();
            if (typeof e.tinytranslate_stream_step_n === 'function') {
                for (;;) {
                    const p = e.tinytranslate_stream_step_n(sH, stepBatch);
                    if (p <= 0) break;
                    toks += p;
                }
            } else {
                while (e.tinytranslate_stream_next(sH)) toks++;
            }
            const decMs = performance.now() - td;
            const totalMs = performance.now() - ts;
            const ptr = typeof e.tinytranslate_stream_result === 'function'
                ? e.tinytranslate_stream_result(sH) >>> 0
                : 0;
            const text = readCStr(ptr);
            e.tinytranslate_stream_free(sH);
            free(inBuf);
            return { encMs, decMs, totalMs, toks, text };
        },
        dispose() {
            e.tinytranslate_free(trH);
            e.tinytranslate_core_free(coreH);
        },
    };
}

const TARGETS = [
    { id: 'blood-v1', kind: 'blood', path: path.join(__dirname, 'target/tinytranslate-blood-v1.wasm') },
    { id: 'blood-simd', kind: 'blood', path: path.join(__dirname, 'target/tinytranslate-blood.wasm') },
    { id: 'blood-optz', kind: 'blood', path: path.join(__dirname, 'target/tinytranslate-blood-optz.wasm') },
    { id: 'blood-scalar', kind: 'blood', path: path.join(__dirname, 'target/tinytranslate-blood-scalar.wasm') },
    { id: 'rust-relaxed', kind: 'rust', path: path.join(repoRoot, 'public/wasm/tinytranslate-relaxed.wasm') },
    { id: 'rust-simd', kind: 'rust', path: path.join(repoRoot, 'public/wasm/tinytranslate.wasm') },
    { id: 'rust-scalar', kind: 'rust', path: path.join(repoRoot, 'public/wasm/tinytranslate-scalar.wasm') },
].filter(t => fs.existsSync(t.path));

const onlySize = process.argv.includes('--size-only');
const quick = process.argv.includes('--quick');
const includeSlow = process.argv.includes('--all');
const ROUNDS = quick ? 3 : 5;

console.log('=== WASM BINARY SIZES & LOAD TIMES ===');
const runners = [];
for (const t of TARGETS) {
    if (onlySize) {
        const raw = fs.readFileSync(t.path).length;
        const gz = gzipSize(t.path);
        console.log(`${t.id.padEnd(14)} raw=${raw.toString().padStart(8)} B  gzip=${gz.toString().padStart(7)} B`);
        continue;
    }
    const r = t.kind === 'blood' ? loadBloodWasm(t.path) : loadRustWasm(t.path);
    console.log(`${t.id.padEnd(14)} raw=${r.rawBytes.toString().padStart(8)} B  gzip=${r.gzipBytes.toString().padStart(7)} B  imports=${r.importsCount}  core=${r.coreLoadMs.toFixed(1)}ms  pair=${r.pairLoadMs.toFixed(1)}ms`);
    runners.push({ id: t.id, r });
}
if (onlySize) process.exit(0);

console.log('\n=== WARMUP & CORRECTNESS ===');
const baseline = new Map();
for (const { id, r } of runners) {
    // Warmup
    r.run(CASES[0]);
}
const exactToks = new Map();
for (const c of CASES) {
    console.log(`\n[CASE ${c.name}]`);
    for (const { id, r } of runners) {
        if ((id === 'blood-v1' || id === 'blood-scalar' || id === 'blood-optz') && !includeSlow && c.name === 'long_para') continue;
        const out = r.run(c, 1);
        if (id === 'rust-relaxed') baseline.set(c.name, out.text);
        if (!exactToks.has(`${id}:${c.name}`)) exactToks.set(`${id}:${c.name}`, out.toks);
        const match = baseline.has(c.name) ? (out.text === baseline.get(c.name) ? 'EXACT' : 'DIFF') : 'REF';
        console.log(`  ${id.padEnd(14)} toks=${String(out.toks).padStart(3)} [${match}] ${JSON.stringify(out.text)}`);
    }
}

console.log(`\n=== TIMING BENCHMARK (ABBA interleaved, ${ROUNDS} rounds median) ===`);
const benchRunners = runners.filter(x => includeSlow || (x.id !== 'blood-v1' && x.id !== 'blood-scalar'));
const stats = new Map();
for (const { id } of benchRunners) {
    const m = new Map();
    for (const c of CASES) m.set(c.name, { enc: [], dec: [], tot: [], toks: exactToks.get(`${id}:${c.name}`) ?? 0 });
    stats.set(id, m);
}
for (let round = 0; round < ROUNDS; round++) {
    const order = round % 2 === 0 ? benchRunners : [...benchRunners].reverse();
    for (const c of CASES) {
        for (const { id, r } of order) {
            const res = r.run(c, 16);
            const st = stats.get(id).get(c.name);
            st.enc.push(res.encMs);
            st.dec.push(res.decMs);
            st.tot.push(res.totalMs);
            if (!st.toks && res.toks) st.toks = res.toks;
        }
    }
}

for (const c of CASES) {
    console.log(`\nCASE ${c.name}:`);
    console.log(`  ${'engine'.padEnd(14)} ${'enc_ms'.padStart(8)} ${'dec_ms'.padStart(8)} ${'tot_ms'.padStart(8)} ${'toks'.padStart(5)} ${'ms/tok'.padStart(8)} ${'tok/s'.padStart(8)}`);
    for (const { id } of benchRunners) {
        const st = stats.get(id).get(c.name);
        const enc = median(st.enc);
        const dec = median(st.dec);
        const tot = median(st.tot);
        const mpt = st.toks > 0 ? dec / st.toks : 0;
        const tps = dec > 0 ? (st.toks * 1000) / dec : 0;
        console.log(`  ${id.padEnd(14)} ${enc.toFixed(2).padStart(8)} ${dec.toFixed(2).padStart(8)} ${tot.toFixed(2).padStart(8)} ${String(st.toks).padStart(5)} ${mpt.toFixed(2).padStart(8)} ${tps.toFixed(1).padStart(8)}`);
    }
}

for (const { r } of runners) r.dispose();
