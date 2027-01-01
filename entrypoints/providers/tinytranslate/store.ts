import {
    extractCachedLanguages,
    formatBytesMiB,
    normalizeTinyTranslateLang,
    requiredPackFiles,
} from './lang';
import {
    TINYTRANSLATE_IDB_NAME,
    TINYTRANSLATE_IDB_STORE,
    TINYTRANSLATE_IDB_VERSION,
    TINYTRANSLATE_MODELS_BASE_URL,
    TINYTRANSLATE_MODELS_QUERY,
    TINYTRANSLATE_PACK_MAGIC,
    type LocalModelSettings,
    type LocalModelStatus,
    type PackDownloadProgress,
    type PackRequirement,
    type StoredPackMeta,
    type StoredPackRecord,
} from './types';

const MAGIC_BYTES = Array.from(TINYTRANSLATE_PACK_MAGIC, ch => ch.charCodeAt(0));

export function verifyPackMagic(bytes: ArrayBuffer): boolean {
    if (bytes.byteLength < MAGIC_BYTES.length) return false;
    const view = new Uint8Array(bytes, 0, MAGIC_BYTES.length);
    for (let i = 0; i < MAGIC_BYTES.length; i++) {
        if (view[i] !== MAGIC_BYTES[i]) return false;
    }
    return true;
}

export function isGzipBuffer(bytes: ArrayBuffer): boolean {
    if (bytes.byteLength < 2) return false;
    const view = new Uint8Array(bytes, 0, 2);
    return view[0] === 0x1f && view[1] === 0x8b;
}

export async function gunzipIfNeeded(bytes: ArrayBuffer): Promise<ArrayBuffer> {
    if (!isGzipBuffer(bytes)) return bytes;
    if (typeof DecompressionStream !== 'function') {
        throw new Error('当前浏览器环境不支持 DecompressionStream(gzip)，无法解压本地模型');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
}

function txDone(tx: IDBTransaction): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('模型存储事务失败'));
        tx.onabort = () => reject(tx.error ?? new Error('模型存储事务中止'));
    });
}

function reqResult<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('模型存储读写失败'));
    });
}

function openModelDatabase(idbFactory: IDBFactory): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
        const req = idbFactory.open(TINYTRANSLATE_IDB_NAME, TINYTRANSLATE_IDB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(TINYTRANSLATE_IDB_STORE)) {
                db.createObjectStore(TINYTRANSLATE_IDB_STORE, { keyPath: 'file' });
            }
        };
        req.onerror = () => reject(req.error ?? new Error('无法打开本地模型数据库'));
        req.onblocked = () => reject(new Error('本地模型数据库被其他标签页占用'));
        req.onsuccess = () => resolve(req.result);
    });
}

export interface DownloadPackOptions {
    signal?: AbortSignal;
    onProgress?: (progress: PackDownloadProgress) => void;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
    query?: string;
}

export class TinyTranslatePackStore {
    private database?: Promise<IDBDatabase>;

    constructor(private readonly getIdb: () => IDBFactory | undefined = () => globalThis.indexedDB) {}

    private async db(): Promise<IDBDatabase> {
        if (!this.database) {
            const factory = this.getIdb();
            if (!factory) throw new Error('当前环境不支持 IndexedDB，无法缓存本地模型');
            const promise = openModelDatabase(factory);
            this.database = promise;
            promise.catch(() => {
                if (this.database === promise) this.database = undefined;
            });
        }
        return this.database;
    }

    async getPack(file: string): Promise<StoredPackRecord | undefined> {
        const db = await this.db();
        const tx = db.transaction(TINYTRANSLATE_IDB_STORE, 'readonly');
        const record = await reqResult<StoredPackRecord | undefined>(
            tx.objectStore(TINYTRANSLATE_IDB_STORE).get(file),
        );
        return record;
    }

    async getPacks(files: string[]): Promise<Map<string, StoredPackRecord>> {
        const result = new Map<string, StoredPackRecord>();
        if (files.length === 0) return result;
        const db = await this.db();
        const tx = db.transaction(TINYTRANSLATE_IDB_STORE, 'readonly');
        const store = tx.objectStore(TINYTRANSLATE_IDB_STORE);
        const entries = await Promise.all(
            files.map(file => reqResult<StoredPackRecord | undefined>(store.get(file)).then(rec => [file, rec] as const)),
        );
        for (const [file, rec] of entries) {
            if (rec) result.set(file, rec);
        }
        return result;
    }

    async getPackBytes(file: string): Promise<ArrayBuffer | undefined> {
        const record = await this.getPack(file);
        return record?.bytes;
    }

    async putPack(record: StoredPackRecord): Promise<void> {
        if (!verifyPackMagic(record.bytes)) {
            throw new Error(`模型文件 ${record.file} 校验失败：魔数不是 ${TINYTRANSLATE_PACK_MAGIC}`);
        }
        const db = await this.db();
        const tx = db.transaction(TINYTRANSLATE_IDB_STORE, 'readwrite');
        tx.objectStore(TINYTRANSLATE_IDB_STORE).put(record);
        await txDone(tx);
    }

    async listPackMeta(): Promise<StoredPackMeta[]> {
        const db = await this.db();
        const tx = db.transaction(TINYTRANSLATE_IDB_STORE, 'readonly');
        const store = tx.objectStore(TINYTRANSLATE_IDB_STORE);
        return new Promise<StoredPackMeta[]>((resolve, reject) => {
            const items: StoredPackMeta[] = [];
            const cursorReq = store.openCursor();
            cursorReq.onerror = () => reject(cursorReq.error ?? new Error('读取模型元数据失败'));
            cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (!cursor) {
                    resolve(items);
                    return;
                }
                const value = cursor.value as Partial<StoredPackRecord>;
                if (value?.file) {
                    items.push({
                        file: value.file,
                        rawBytes: typeof value.rawBytes === 'number' ? value.rawBytes : value.bytes?.byteLength ?? 0,
                        gzipBytes: value.gzipBytes,
                        updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
                    });
                }
                cursor.continue();
            };
        });
    }

    private async listPackKeys(): Promise<string[]> {
        const db = await this.db();
        const tx = db.transaction(TINYTRANSLATE_IDB_STORE, 'readonly');
        const store = tx.objectStore(TINYTRANSLATE_IDB_STORE);
        if (typeof store.getAllKeys === 'function') {
            const keys = await reqResult<IDBValidKey[]>(store.getAllKeys());
            return keys.map(String);
        }
        // 兼容未实现 getAllKeys 的环境/fake IDB：仅遍历 key，不反序列化 value（bytes）。
        if (typeof store.openKeyCursor === 'function') {
            return new Promise<string[]>((resolve, reject) => {
                const keys: string[] = [];
                const cursorReq = store.openKeyCursor();
                cursorReq.onerror = () => reject(cursorReq.error ?? new Error('读取模型键列表失败'));
                cursorReq.onsuccess = () => {
                    const cursor = cursorReq.result;
                    if (!cursor) {
                        resolve(keys);
                        return;
                    }
                    if (cursor.key !== undefined && cursor.key !== null) {
                        keys.push(String(cursor.key));
                    }
                    cursor.continue();
                };
            });
        }
        // 兜底极简 mock（同时缺少 getAllKeys 与 openKeyCursor）；真实浏览器均走 getAllKeys。
        const metas = await this.listPackMeta();
        return metas.map(m => m.file);
    }

    async missingFiles(files: string[]): Promise<string[]> {
        if (files.length === 0) return [];
        const cached = new Set(await this.listPackKeys());
        return files.filter(f => !cached.has(f));
    }

    async clearCache(): Promise<void> {
        const db = await this.db();
        const tx = db.transaction(TINYTRANSLATE_IDB_STORE, 'readwrite');
        tx.objectStore(TINYTRANSLATE_IDB_STORE).clear();
        await txDone(tx);
    }

    async close(): Promise<void> {
        if (!this.database) return;
        const db = await this.database.catch(() => undefined);
        this.database = undefined;
        db?.close();
    }

    // 下载单个 .ttpack（优先 .gz，404 回退未压缩），解压后校验 TTPACK03 魔数再原子写入 IDB。
    async downloadPack(req: PackRequirement, options: DownloadPackOptions = {}): Promise<StoredPackRecord> {
        const {
            signal,
            onProgress,
            fetchImpl = globalThis.fetch,
            baseUrl = TINYTRANSLATE_MODELS_BASE_URL,
            query = TINYTRANSLATE_MODELS_QUERY,
        } = options;
        signal?.throwIfAborted();

        const gzUrl = `${baseUrl}${req.file}.gz${query}`;
        const rawUrl = `${baseUrl}${req.file}${query}`;

        let response = await fetchImpl(gzUrl, { signal });
        if (!response.ok && response.status === 404) {
            await response.body?.cancel?.().catch(() => {});
            response = await fetchImpl(rawUrl, { signal });
        }
        if (!response.ok) {
            await response.body?.cancel?.().catch(() => {});
            throw new Error(`下载模型 ${req.file} 失败（HTTP ${response.status}）`);
        }

        const headerLen = Number(response.headers?.get?.('content-length') ?? 0);
        const total = headerLen > 0 ? headerLen : req.estGzipBytes;

        let downloaded: ArrayBuffer;
        if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let loaded = 0;
            onProgress?.({ file: req.file, loaded: 0, total, phase: 'downloading' });
            for (;;) {
                signal?.throwIfAborted();
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                    chunks.push(value);
                    loaded += value.byteLength;
                    onProgress?.({ file: req.file, loaded, total: Math.max(total, loaded), phase: 'downloading' });
                }
            }
            const merged = new Uint8Array(loaded);
            let offset = 0;
            for (const chunk of chunks) {
                merged.set(chunk, offset);
                offset += chunk.byteLength;
            }
            downloaded = merged.buffer;
        } else {
            downloaded = await response.arrayBuffer();
            onProgress?.({ file: req.file, loaded: downloaded.byteLength, total: downloaded.byteLength, phase: 'downloading' });
        }

        signal?.throwIfAborted();
        const gzipped = isGzipBuffer(downloaded);
        onProgress?.({ file: req.file, loaded: downloaded.byteLength, total: Math.max(total, downloaded.byteLength), phase: 'decompressing' });
        const bytes = await gunzipIfNeeded(downloaded);

        signal?.throwIfAborted();
        onProgress?.({ file: req.file, loaded: downloaded.byteLength, total: Math.max(total, downloaded.byteLength), phase: 'verifying' });
        if (!verifyPackMagic(bytes)) {
            throw new Error(`模型文件 ${req.file} 校验失败：魔数不是 ${TINYTRANSLATE_PACK_MAGIC}`);
        }

        const record: StoredPackRecord = {
            file: req.file,
            bytes,
            rawBytes: bytes.byteLength,
            gzipBytes: gzipped ? downloaded.byteLength : undefined,
            updatedAt: Date.now(),
        };

        signal?.throwIfAborted();
        onProgress?.({ file: req.file, loaded: downloaded.byteLength, total: Math.max(total, downloaded.byteLength), phase: 'saving' });
        await this.putPack(record);
        return record;
    }

    // 零 Offscreen 冷启动直接查询 IDB 模型缓存状态。
    async getStatus(settings: LocalModelSettings): Promise<LocalModelStatus> {
        const target = normalizeTinyTranslateLang(settings.to);
        if (!target) {
            return {
                availability: 'unavailable',
                message: `TinyTranslate 暂不支持目标语言「${settings.to}」。`,
            };
        }

        let metas: StoredPackMeta[];
        try {
            metas = await this.listPackMeta();
        } catch (error) {
            return {
                availability: 'unavailable',
                message: error instanceof Error ? error.message : '无法读取本地模型缓存。',
            };
        }

        const cachedBytes = metas.reduce((sum, m) => sum + m.rawBytes, 0);
        const cachedLanguages = extractCachedLanguages(metas.map(m => m.file));
        const cachedSet = new Set(metas.map(m => m.file));
        const needed = requiredPackFiles(settings.sources, settings.to);
        const missing = needed.filter(file => !cachedSet.has(file));
        const autoHint = settings.sources.length === 0
            ? '（未勾选原文语言时默认准备英语包，可在原文语言里勾选所需语种）'
            : '';

        if (missing.length === 0) {
            return {
                availability: 'available',
                message: `本地模型已就绪（已缓存 ${formatBytesMiB(cachedBytes)}）。${autoHint}`,
                cachedBytes,
                cachedLanguages,
            };
        }

        return {
            availability: 'downloadable',
            message: `缺少 ${missing.length} 个模型文件，点击下载后即可离线翻译。${autoHint}`,
            detail: `待下载：${missing.join('、')}`,
            cachedBytes,
            cachedLanguages,
        };
    }
}

export const packStore = new TinyTranslatePackStore();
