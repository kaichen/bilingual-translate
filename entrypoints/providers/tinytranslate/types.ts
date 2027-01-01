import type { LocalModelStatus, RequestPriority } from '../../utils/messages';
export type { LocalModelSettings, LocalModelStatus } from '../../utils/messages';

export const TINYTRANSLATE_CACHE_VERSION = 'ttpack03-v1';
export const TINYTRANSLATE_MODELS_BASE_URL = 'https://dkaraush.github.io/tinytranslate/models/';
export const TINYTRANSLATE_MODELS_QUERY = '?v=61229-links';
export const TINYTRANSLATE_PORT_NAME = 'tinytranslate-offscreen';

export const TINYTRANSLATE_IDB_NAME = 'bilingual-translate-models';
export const TINYTRANSLATE_IDB_VERSION = 1;
export const TINYTRANSLATE_IDB_STORE = 'packs';
export const TINYTRANSLATE_PACK_MAGIC = 'TTPACK03';

export type PackKind = 'core' | 'lang' | 'in' | 'out';

export interface PackRequirement {
    file: string;
    kind: PackKind;
    lang?: string;
    estGzipBytes: number;
}

export interface StoredPackMeta {
    file: string;
    rawBytes: number;
    gzipBytes?: number;
    updatedAt: number;
}

export interface StoredPackRecord extends StoredPackMeta {
    bytes: ArrayBuffer;
}

export interface PackDownloadProgress {
    file: string;
    loaded: number;
    total: number;
    phase: 'downloading' | 'decompressing' | 'verifying' | 'saving';
}

export interface InferRequest {
    src: string;
    tgt: string;
    text: string;
    isHtml: boolean;
    beam: number;
    ctrlMask: number;
    priority?: RequestPriority;
    signal: AbortSignal;
    timeout?: number;
    check?: () => void;
}

// SW <-> Offscreen Port 协议
export type OffscreenCommand =
    | {
        type: 'translate';
        webGpu?: boolean;
        id: string;
        src: string;
        tgt: string;
        text: string;
        isHtml: boolean;
        beam: number;
        ctrlMask: number;
    }
    | { type: 'cancel'; id: string }
    | { type: 'download'; id: string; packs: PackRequirement[] }
    | { type: 'cancelDownload'; id: string }
    | { type: 'warmup'; src?: string; tgt?: string }
    | { type: 'release' };

export type OffscreenEvent =
    | { type: 'done'; backend?: LocalModelStatus['backend']; id: string; text: string; ms: number; steps: number }
    | { type: 'cancelled'; id: string }
    | { type: 'error'; id: string; error: string }
    | {
        type: 'downloadProgress';
        id: string;
        file: string;
        fileIndex: number;
        fileCount: number;
        loaded: number;
        total: number;
        overallLoaded: number;
        overallTotal: number;
        phase: PackDownloadProgress['phase'];
    }
    | { type: 'downloadDone'; id: string }
    | { type: 'downloadError'; id: string; error: string }
    | { type: 'released' };

// Offscreen <-> Worker 协议
export type WorkerCommand =
    | { type: 'init'; threads?: number; module?: WebAssembly.Module; variant?: string }
    | { type: 'loadCore'; buf: ArrayBuffer }
    | { type: 'loadPack'; kind: Exclude<PackKind, 'core'>; lang: string; buf: ArrayBuffer }
    | {
        type: 'loadPacks';
        core?: ArrayBuffer;
        packs: Array<{ kind: Exclude<PackKind, 'core'>; lang: string; buf: ArrayBuffer }>;
    }
    | {
        type: 'translate';
        id: string;
        src: string;
        tgt: string;
        text: string;
        isHtml: boolean;
        beam: number;
        ctrlMask: number;
    }
    | { type: 'cancel'; id: string }
    | { type: 'dispose' };

export type WorkerEvent =
    | { type: 'ready'; variant: string }
    | { type: 'coreLoaded'; ms: number }
    | { type: 'packLoaded'; kind: Exclude<PackKind, 'core'>; lang: string }
    | { type: 'done'; backend?: LocalModelStatus['backend']; id: string; text: string; ms: number; steps: number }
    | { type: 'cancelled'; id: string }
    | { type: 'error'; id?: string; error: string };
