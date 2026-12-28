import {services} from "../../config/option";
import {config} from "@/entrypoints/config/config";

export const MICROSOFT_BATCH_MAX_ITEMS = 30;
const MICROSOFT_BATCH_MAX_CHARS = 10_000;
const MICROSOFT_BATCH_WINDOW_MS = 25;
const JWT_REFRESH_BUFFER_SEC = 60;
const JWT_FALLBACK_TTL_SEC = 300;

let cachedJwt = '';
let cachedJwtExp = 0;
let jwtPromise: Promise<string> | null = null;

interface PendingItem {
    text: string;
    resolve: (value: string) => void;
    reject: (reason: unknown) => void;
}

interface PendingBatch {
    from: string;
    to: string;
    items: PendingItem[];
    chars: number;
    timer: ReturnType<typeof setTimeout> | null;
}

const batches = new Map<string, PendingBatch>();

function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

function isJwtValid(token: string, exp?: number): boolean {
    if (!token) return false;
    const expiry = exp ?? parseJwt(token)?.exp;
    return typeof expiry === 'number' && expiry > nowSeconds() + JWT_REFRESH_BUFFER_SEC;
}

function invalidateJwt(failedToken?: string) {
    if (!failedToken || cachedJwt === failedToken) {
        cachedJwt = '';
        cachedJwtExp = 0;
    }
}

async function getJwtToken(configuredToken?: string): Promise<string> {
    if (configuredToken && isJwtValid(configuredToken)) {
        return configuredToken;
    }
    if (cachedJwt && isJwtValid(cachedJwt, cachedJwtExp)) {
        return cachedJwt;
    }
    if (jwtPromise) {
        return jwtPromise;
    }
    jwtPromise = (async () => {
        const resp = await fetch("https://edge.microsoft.com/translate/auth");
        if (!resp.ok) {
            throw new Error(`请求失败: ${resp}`);
        }
        const token = await resp.text();
        const decoded = parseJwt(token);
        cachedJwt = token;
        cachedJwtExp = typeof decoded?.exp === 'number' ? decoded.exp : nowSeconds() + JWT_FALLBACK_TTL_SEC;
        return token;
    })().finally(() => {
        jwtPromise = null;
    });
    return jwtPromise;
}

// 微软翻译批量核心：复用于微批处理队列与输入框翻译（background）。from 为空串表示自动检测。
export async function microsoftTranslateBatch(texts: string[], from: string, to: string): Promise<string[]> {
    if (texts.length === 0) return [];
    const configuredToken = config.token[services.microsoft];
    const url = `https://api-edge.cognitive.microsofttranslator.com/translate?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&api-version=3.0&includeSentenceLength=true&textType=html`;
    const body = JSON.stringify(texts.map(Text => ({Text})));

    const post = async (allowAuthRetry: boolean): Promise<string[]> => {
        const jwtToken = await getJwtToken(configuredToken);
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + jwtToken,
        };
        if (configuredToken) {
            headers['Ocp-Apim-Subscription-Key'] = configuredToken;
        }
        const resp = await fetch(url, {
            method: 'POST',
            headers,
            body,
        });

        if (resp.status === 401 && allowAuthRetry) {
            invalidateJwt(jwtToken);
            return post(false);
        }

        if (!resp.ok) {
            console.log(resp);
            throw new Error(`翻译失败: ${resp.status} ${resp.statusText} body: ${await resp.text()}`);
        }

        const result = await resp.json();
        if (!Array.isArray(result) || result.length !== texts.length) {
            throw new Error(`翻译失败: 返回条数不匹配（预期 ${texts.length}，实际 ${Array.isArray(result) ? result.length : '非数组'}）`);
        }
        return result.map((item: any) => item.translations[0].text);
    };

    return post(true);
}

// 微软翻译单条核心：供输入框翻译即时返回，复用 JWT 缓存。from 为空串表示自动检测。
export async function microsoftTranslate(text: string, from: string, to: string): Promise<string> {
    const [translated] = await microsoftTranslateBatch([text], from, to);
    return translated;
}

function flushBatch(key: string) {
    const batch = batches.get(key);
    if (!batch) return;
    batches.delete(key);
    if (batch.timer) {
        clearTimeout(batch.timer);
        batch.timer = null;
    }
    const texts = batch.items.map(item => item.text);
    microsoftTranslateBatch(texts, batch.from, batch.to).then(
        results => {
            batch.items.forEach((item, index) => item.resolve(results[index]));
        },
        error => {
            batch.items.forEach(item => item.reject(error));
        },
    );
}

function enqueueMicrosoftTranslate(text: string, from: string, to: string): Promise<string> {
    const key = `${from}\0${to}`;
    const existing = batches.get(key);
    if (existing && (existing.items.length >= MICROSOFT_BATCH_MAX_ITEMS || existing.chars + text.length > MICROSOFT_BATCH_MAX_CHARS)) {
        flushBatch(key);
    }

    return new Promise<string>((resolve, reject) => {
        let batch = batches.get(key);
        if (!batch) {
            batch = {from, to, items: [], chars: 0, timer: null};
            batches.set(key, batch);
        }
        batch.items.push({text, resolve, reject});
        batch.chars += text.length;

        if (batch.items.length >= MICROSOFT_BATCH_MAX_ITEMS || batch.chars >= MICROSOFT_BATCH_MAX_CHARS) {
            flushBatch(key);
        } else if (!batch.timer) {
            batch.timer = setTimeout(() => flushBatch(key), MICROSOFT_BATCH_WINDOW_MS);
        }
    });
}

function microsoft(message: any): Promise<string> {
    // 原文语言由微软自动检测；是否翻译由页面按原文语言列表决定
    return enqueueMicrosoftTranslate(message.origin, '', config.to);
}

export function resetMicrosoftStateForTest(): void {
    cachedJwt = '';
    cachedJwtExp = 0;
    jwtPromise = null;
    for (const batch of batches.values()) {
        if (batch.timer) clearTimeout(batch.timer);
    }
    batches.clear();
}

// 解析 jwt，返回解析后对象
function parseJwt(token: string) {
    try {
        const base64Url = token.split('.')[1];
        const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
        const jsonPayload = decodeURIComponent(atob(base64).split('').map(c => {
            return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
        }).join(''));
        return JSON.parse(jsonPayload);
    } catch (e) {
        return null;
    }
}

export default microsoft;