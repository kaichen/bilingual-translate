// 只由扩展后台使用。键按浏览器提供的页面来源分区，值不包含原文、请求参数或凭据。
const DAY = 24 * 60 * 60 * 1000;
const STORE = 'translations';
const CAPACITY = 2000;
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
    private database?: Promise<IDBDatabase | undefined>;
    private epoch = 0;

    ticket(site: string, key: string): CacheTicket {
        return { key: site + '\n' + key, epoch: this.epoch };
    }

    private remember(entry: Entry) {
        this.memory.delete(entry.key);
        this.memory.set(entry.key, entry);
        if (this.memory.size > 256) this.memory.delete(this.memory.keys().next().value!);
    }

    async get(ticket: CacheTicket): Promise<string | undefined> {
        const { key, epoch } = ticket;
        if (epoch !== this.epoch) return;
        const hit = this.memory.get(key);
        if (hit && hit.expires > Date.now()) return hit.value;
        this.memory.delete(key);
        try {
            const db = await (this.database ??= openDatabase());
            if (!db || epoch !== this.epoch) return;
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

    async put(ticket: CacheTicket, value: string) {
        if (!value || value.length > 16_384 || ticket.epoch !== this.epoch) return;
        const entry = { key: ticket.key, value, expires: Date.now() + DAY };
        this.remember(entry);
        try {
            const db = await (this.database ??= openDatabase());
            if (!db || ticket.epoch !== this.epoch) return;
            const tx = db.transaction(STORE, 'readwrite');
            const store = tx.objectStore(STORE);
            store.put(entry);
            trim(store);
            await transactionDone(tx);
        } catch { /* 持久化失败时保留内存副本，不重复请求翻译。 */ }
    }

    // 清理操作之前签发的票据不能在清理完成后回写旧结果。
    async clear(site: string) {
        this.epoch++;
        const prefix = site + '\n';
        for (const key of this.memory.keys()) if (key.startsWith(prefix)) this.memory.delete(key);
        const db = await (this.database ??= openDatabase());
        if (!db) return;
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
        await transactionDone(tx);
    }
}

export const cache = new TranslationCache();
