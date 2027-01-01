import type { TinyTranslateWasmExports } from './worker';

// 对齐上游 web/index.html 的 parallel_for ABI。每个助手独占栈与 TLS。
interface ThreadExports extends TinyTranslateWasmExports {
    __stack_pointer: WebAssembly.Global;
    __tls_size: WebAssembly.Global;
    __wasm_init_tls(ptr: number): void;
    tinytranslate_web_task(task: number, ctx: number, index: number): void;
    tinytranslate_web_parallel_for(): number;
    tinytranslate_set_parallel_for(ptr: number, callback: number, ctx: number, count: number): void;
}

export interface HelperInit {
    type: 'helper';
    module: WebAssembly.Module;
    memory: WebAssembly.Memory;
    control: Int32Array;
    top: number;
    tls: number;
}

const STEP = 0, COUNT = 1, NEXT = 2, DONE = 3, TASK = 4, CTX = 5;
function participate(c: Int32Array, wasm: ThreadExports) {
    for (;;) {
        const index = Atomics.add(c, NEXT, 1);
        if (index >= c[COUNT]) return;
        wasm.tinytranslate_web_task(c[TASK], c[CTX], index);
    }
}

export function runHelper({ module, memory, control: c, top, tls }: HelperInit) {
    const wasm = new WebAssembly.Instance(module, {
        env: { memory, parallel_for: () => { throw new Error('不支持嵌套并行'); } },
    }).exports as unknown as ThreadExports;
    wasm.__stack_pointer.value = top;
    wasm.__wasm_init_tls(tls);
    let seen = 0;
    self.postMessage('ready');
    for (;;) {
        for (let i = 0; Atomics.load(c, STEP) === seen; i++) {
            if (i >= 2000) Atomics.wait(c, STEP, seen);
        }
        seen = Atomics.load(c, STEP);
        participate(c, wasm);
        Atomics.add(c, DONE, 1);
        Atomics.notify(c, DONE);
    }
}

export async function loadThreaded(url: string, threads: number) {
    const module = await WebAssembly.compile(await (await fetch(url)).arrayBuffer());
    const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
    const c = new Int32Array(new SharedArrayBuffer(64));
    function parallel_for(count: number, task: number, ctx: number) {
        c[COUNT] = count;
        c[TASK] = task;
        c[CTX] = ctx;
        Atomics.store(c, NEXT, 0);
        Atomics.store(c, DONE, 0);
        Atomics.add(c, STEP, 1);
        Atomics.notify(c, STEP);
        participate(c, wasm);
        for (let i = 0; ; i++) {
            const done = Atomics.load(c, DONE);
            if (done === threads - 1) return;
            if (i >= 2000 && Atomics.wait(c, DONE, done, 2000) === 'timed-out') {
                throw new Error('TinyTranslate 并行任务超时');
            }
        }
    }
    const wasm = new WebAssembly.Instance(module, { env: { memory, parallel_for } }).exports as unknown as ThreadExports;
    await Promise.all(Array.from({ length: threads - 1 }, () => new Promise<void>((resolve, reject) => {
        const stack = 1 << 20;
        const base = wasm.tinytranslate_alloc(stack);
        const tls = wasm.tinytranslate_alloc(wasm.__tls_size.value);
        if (!base || !tls) throw new Error('辅助线程内存不足');
        const helper = new Worker(self.location.href);
        helper.onerror = helper.onmessageerror = () => reject(new Error('辅助线程启动失败'));
        helper.onmessage = ({ data }) => data === 'ready' ? resolve() : reject(new Error(data.error));
        helper.postMessage({ type: 'helper', module, memory, control: c, top: base + stack, tls } satisfies HelperInit);
    })));
    return {
        ...wasm,
        memory,
        tinytranslate_load(...args: Parameters<TinyTranslateWasmExports['tinytranslate_load']>) {
            const ptr = wasm.tinytranslate_load(...args);
            if (ptr) wasm.tinytranslate_set_parallel_for(ptr, wasm.tinytranslate_web_parallel_for(), 0, threads);
            return ptr;
        },
    };
}
