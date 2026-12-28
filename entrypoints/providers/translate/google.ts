import {method} from "../../utils/constant";
import {config} from "@/entrypoints/config/config";

export const GOOGLE_BATCH_MAX_ITEMS = 15;
export const GOOGLE_BATCH_MAX_CHARS = 1200;
const GOOGLE_BATCH_WINDOW_MS = 25;
const GOOGLE_BATCH_SEP = '\n⟪BT_SEP⟫\n';
const GOOGLE_BATCH_SEP_RE = /\s*⟪BT_SEP⟫\s*/;

interface PendingGoogleItem {
    text: string;
    resolve: (value: string) => void;
    reject: (reason: unknown) => void;
}

interface PendingGoogleBatch {
    to: string;
    items: PendingGoogleItem[];
    chars: number;
    timer: ReturnType<typeof setTimeout> | null;
}

const googleBatches = new Map<string, PendingGoogleBatch>();

async function googleTranslateSingle(text: string, to: string): Promise<string> {
    const params: Record<string, string | number> = {
        client: 'gtx', sl: 'auto', tl: to, dt: 't', strip: 1, nonced: 1,
        q: encodeURIComponent(text),
    };
    const queryString = Object.keys(params).map((key: string) => key + '=' + params[key]).join('&');

    const resp = await fetch('https://translate.googleapis.com/translate_a/single?' + queryString, {
        method: method.GET,
    });

    if (resp.ok) {
        const result = await resp.json();
        let sentence = '';
        result[0].forEach((e: any) => sentence += e[0]);
        return sentence;
    } else {
        console.log(resp);
        throw new Error(`翻译失败: ${resp.status} ${resp.statusText} body: ${await resp.text()}`);
    }
}

function flushGoogleBatch(to: string) {
    const batch = googleBatches.get(to);
    if (!batch) return;
    googleBatches.delete(to);
    if (batch.timer) {
        clearTimeout(batch.timer);
        batch.timer = null;
    }

    const { items } = batch;
    if (items.length === 1) {
        const only = items[0];
        googleTranslateSingle(only.text, to).then(only.resolve, only.reject);
        return;
    }

    const joined = items.map(item => item.text).join(GOOGLE_BATCH_SEP);
    googleTranslateSingle(joined, to).then(
        async output => {
            const parts = output.split(GOOGLE_BATCH_SEP_RE);
            if (parts.length === items.length) {
                items.forEach((item, i) => item.resolve(parts[i]));
                return;
            }
            // 分隔符被改写导致条数不匹配时，回退逐条请求
            await Promise.all(items.map(item =>
                googleTranslateSingle(item.text, to).then(item.resolve, item.reject),
            ));
        },
        error => {
            items.forEach(item => item.reject(error));
        },
    );
}

function google(message: any): Promise<string> {
    const text = String(message?.origin ?? '');
    const to = config.to;
    if (text.length > GOOGLE_BATCH_MAX_CHARS || text.includes('⟪BT_SEP⟫')) {
        return googleTranslateSingle(text, to);
    }

    const existing = googleBatches.get(to);
    if (existing && (existing.items.length >= GOOGLE_BATCH_MAX_ITEMS || existing.chars + text.length > GOOGLE_BATCH_MAX_CHARS)) {
        flushGoogleBatch(to);
    }

    return new Promise<string>((resolve, reject) => {
        let batch = googleBatches.get(to);
        if (!batch) {
            batch = { to, items: [], chars: 0, timer: null };
            googleBatches.set(to, batch);
        }
        batch.items.push({ text, resolve, reject });
        batch.chars += text.length;

        if (batch.items.length >= GOOGLE_BATCH_MAX_ITEMS || batch.chars >= GOOGLE_BATCH_MAX_CHARS) {
            flushGoogleBatch(to);
        } else if (!batch.timer) {
            batch.timer = setTimeout(() => flushGoogleBatch(to), GOOGLE_BATCH_WINDOW_MS);
        }
    });
}

export function resetGoogleBatchForTest(): void {
    for (const batch of googleBatches.values()) {
        if (batch.timer) clearTimeout(batch.timer);
    }
    googleBatches.clear();
}

export default google;