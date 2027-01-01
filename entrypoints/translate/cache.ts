// 只由扩展后台使用。键按浏览器提供的页面来源分区，值不包含原文、请求参数或凭据。
const DAY = 24 * 60 * 60 * 1000;
const STORE = 'translations';
const CAPACITY = 2000;
const MEMORY_LIMIT = 2048;
const FLUSH_DELAY_MS = 150;
const FLUSH_BATCH_SIZE = 32;
const TRIM_INTERVAL = 64;

interface Entry { key: string; value: string; expires: number }
export interface CacheTicket { key: string; epoch: number }

function openDatabase(): Promise<IDBDatabase | undefined> {
    return new Promise<IDBDatabase | undefined>((resolve, reject) => {
        const request = indexedDB.open('bilingual-translate', 1);
        request.onupgradeneeded = () => {
            const store = request.result.createObjectStore(STORE, { keyPath: 'key' });
            store.createIndex('expires', 'expires');
        };
        request.onerror = request.onblocked = () => reject(new Error('缓存暂不可用'));
        request.onsuccess = () => resolve(request.result);
    }).catch(() => undefined);
}

function transactionDone(tx: IDBTransaction) {
    return new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

function trim(store: IDBObjectStore) {
    const count = store.count();
    count.onsuccess = () => {
        let extra = count.result - CAPACITY;
        const now = Date.now();
        const cursor = store.index('expires').openKeyCursor();
        cursor.onsuccess = () => {
            const row = cursor.result;
            if (!row || (extra <= 0 && Number(row.key) > now)) return;
            store.delete(row.primaryKey);
            extra--;
            row.continue();
        };
    };
}

export class TranslationCache {
    private readonly memory = new Map<string, Entry>();
    private readonly pendingWrites = new Map<string, Entry>();
    private knownKeys?: Set<string>;
    private hydrating?: Promise<IDBDatabase | undefined>;
    private database?: Promise<IDBDatabase | undefined>;
    private flushTimer?: ReturnType<typeof setTimeout>;
    private flushInFlight: Promise<void> = Promise.resolve();
    private writesSinceTrim = 0;
    private epoch = 0;

    ticket(site: string, key: string): CacheTicket {
        return { key: site + '\n' + key, epoch: this.epoch };
    }

    private remember(entry: Entry) {
        this.memory.delete(entry.key);
        this.memory.set(entry.key, entry);
        if (this.memory.size > MEMORY_LIMIT) this.memory.delete(this.memory.keys().next().value!);
    }

    private ensureDb(): Promise<IDBDatabase | undefined> {
        if (!this.hydrating) {
            this.database ??= openDatabase();
            this.hydrating = this.database.then(async db => {
                if (!db) return undefined;
                if (!this.knownKeys) {
                    const keys = await new Promise<string[] | undefined>(resolve => {
                        try {
                            const store = db.transaction(STORE, 'readonly').objectStore(STORE);
                            if (typeof store.getAllKeys !== 'function') { resolve(undefined); return; }
                            const req = store.getAllKeys();
                            req.onsuccess = () => resolve(req.result.map(String));
                            req.onerror = () => resolve(undefined);
                        } catch { resolve(undefined); }
                    });
                    if (keys) {
                        const set = new Set(keys);
                        // 合并水合期间已写入内存/待写的新键
                        for (const k of this.memory.keys()) set.add(k);
                        for (const k of this.pendingWrites.keys()) set.add(k);
                        this.knownKeys = set;
                    }
                }
                return db;
            });
        }
        return this.hydrating;
    }

    private scheduleFlush() {
        if (this.pendingWrites.size >= FLUSH_BATCH_SIZE) {
            if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = undefined; }
            void this.flush();
            return;
        }
        if (this.flushTimer) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = undefined;
            void this.flush();
        }, FLUSH_DELAY_MS);
    }

    flush(): Promise<void> {
        if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = undefined; }
        if (this.pendingWrites.size === 0) return this.flushInFlight;
        const batch = Array.from(this.pendingWrites.values());
        this.pendingWrites.clear();
        const runEpoch = this.epoch;

        const next = this.flushInFlight.then(async () => {
            try {
                const db = await this.ensureDb();
                if (!db || runEpoch !== this.epoch || batch.length === 0) return;
                const tx = db.transaction(STORE, 'readwrite');
                const store = tx.objectStore(STORE);
                for (const entry of batch) {
                    if (this.memory.get(entry.key) === entry || !this.memory.has(entry.key)) {
                        store.put(entry);
                    }
                }
                this.writesSinceTrim += batch.length;
                if (this.writesSinceTrim >= TRIM_INTERVAL) {
                    this.writesSinceTrim = 0;
                    trim(store);
                }
                await transactionDone(tx);
            } catch { /* 持久化失败时保留内存副本，不重复请求翻译。 */ }
        });
        this.flushInFlight = next;
        return next;
    }

    async get(ticket: CacheTicket): Promise<string | undefined> {
        const { key, epoch } = ticket;
        if (epoch !== this.epoch) return;
        const hit = this.memory.get(key);
        if (hit && hit.expires > Date.now()) return hit.value;
        this.memory.delete(key);
        // knownKeys 已水合且不存在该键 -> 0ms 跳过 IDB 读事务
        if (this.knownKeys && !this.knownKeys.has(key)) return;
        try {
            const db = await this.ensureDb();
            if (!db || epoch !== this.epoch) return;
            if (this.knownKeys && !this.knownKeys.has(key)) return;
            const entry = await new Promise<Entry | undefined>((resolve, reject) => {
                const request = db.transaction(STORE).objectStore(STORE).get(key);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            if (!entry || epoch !== this.epoch || entry.expires <= Date.now()) return;
            this.remember(entry);
            return entry.value;
        } catch { return; }
    }

    async put(ticket: CacheTicket, value: string): Promise<void> {
        if (!value || value.length > 16_384 || ticket.epoch !== this.epoch) return;
        const entry: Entry = { key: ticket.key, value, expires: Date.now() + DAY };
        this.remember(entry);
        this.knownKeys?.add(entry.key);
        this.pendingWrites.set(entry.key, entry);
        this.scheduleFlush();
    }

    // 清理操作之前签发的票据不能在清理完成后回写旧结果。
    async clear(site: string) {
        this.epoch++;
        const prefix = site + '\n';
        for (const key of this.memory.keys()) if (key.startsWith(prefix)) this.memory.delete(key);
        for (const key of this.pendingWrites.keys()) if (key.startsWith(prefix)) this.pendingWrites.delete(key);
        if (this.knownKeys) {
            for (const key of this.knownKeys) if (key.startsWith(prefix)) this.knownKeys.delete(key);
        }
        await this.flushInFlight;
        const db = await this.ensureDb();
        if (!db) return;
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
        await transactionDone(tx);
    }
}

export const cache = new TranslationCache();
