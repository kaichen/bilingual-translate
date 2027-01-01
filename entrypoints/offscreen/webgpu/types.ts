// 当前项目的 lib.dom 未包含 WebGPU。只声明本后端用到的接口，不污染全局类型。
export interface Buffer {
    destroy(): void;
    mapAsync(mode: number): Promise<void>;
    getMappedRange(): ArrayBuffer;
    unmap(): void;
}

interface Pass {
    setPipeline(pipeline: object): void;
    setBindGroup(index: number, group: object, offsets: number[]): void;
    dispatchWorkgroups(x: number, y: number): void;
    end(): void;
}

interface Encoder {
    beginComputePass(): Pass;
    copyBufferToBuffer(src: Buffer, offset: number, dst: Buffer, start: number, size: number): void;
    finish(): object;
}

export interface Device {
    lost: Promise<{ message: string }>;
    destroy(): void;
    addEventListener(name: 'uncapturederror', fn: (event: { error: Error }) => void): void;
    createBuffer(desc: { size: number; usage: number }): Buffer;
    createShaderModule(desc: { code: string }): object;
    createComputePipelineAsync(desc: object): Promise<object>;
    createBindGroupLayout(desc: object): object;
    createPipelineLayout(desc: object): object;
    createBindGroup(desc: object): object;
    createCommandEncoder(): Encoder;
    queue: {
        writeBuffer(dst: Buffer, offset: number, data: ArrayBufferView): void;
        submit(commands: object[]): void;
    };
}

interface Adapter {
    features: Set<string>;
    requestDevice(desc: { requiredFeatures: string[] }): Promise<Device>;
}

export function adapter(): Promise<Adapter | null> | undefined {
    return (globalThis.navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } })?.gpu?.requestAdapter();
}

export const STORAGE = 128, COPY_DST = 8, COPY_SRC = 4, MAP_READ = 1;
