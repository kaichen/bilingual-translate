import { batchProvider } from '../batch';
import type { ProviderTask } from '../request';

export const MICROSOFT_BATCH_MAX_ITEMS = 30;
const MICROSOFT_BATCH_MAX_CHARS = 10_000;
const MICROSOFT_BATCH_WINDOW_MS = 25;
const JWT_REFRESH_BUFFER_SEC = 60;
const JWT_FALLBACK_TTL_SEC = 300;

let cachedJwt = '';
let cachedJwtExp = 0;
let jwtPromise: Promise<string> | null = null;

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
export async function microsoftTranslateBatch(texts: string[], from: string, to: string, task?: ProviderTask): Promise<string[]> {
    if (texts.length === 0) return [];
    const configuredToken = task?.route.token;
    const url = `https://api-edge.cognitive.microsofttranslator.com/translate?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&api-version=3.0&includeSentenceLength=true&textType=html`;
    const body = JSON.stringify(texts.map(Text => ({Text})));

    const post = async (allowAuthRetry: boolean): Promise<string[]> => {
        const jwtToken = await getJwtToken(configuredToken);
        task?.check();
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
            throw new Error(`翻译失败: ${resp.status} ${resp.statusText}`);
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

const microsoft = batchProvider({
    size: MICROSOFT_BATCH_MAX_ITEMS, chars: MICROSOFT_BATCH_MAX_CHARS, delay: MICROSOFT_BATCH_WINDOW_MS,
    send: (task, texts) => microsoftTranslateBatch(texts, '', task.route.to, task),
});

export function resetMicrosoftStateForTest(): void {
    cachedJwt = '';
    cachedJwtExp = 0;
    jwtPromise = null;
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
