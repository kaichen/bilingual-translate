import { batchProvider } from '../batch';
import { checkedFetch, NetworkError } from '../network';

export const MICROSOFT_BATCH_MAX_ITEMS = 30;
const MICROSOFT_BATCH_MAX_CHARS = 10_000;
const MICROSOFT_BATCH_WINDOW_MS = 25;
const JWT_REFRESH_BUFFER_SEC = 60;
const JWT_FALLBACK_TTL_SEC = 300;

let cachedJwt = '';
let cachedJwtExp = 0;
interface Authentication {
    controller: AbortController;
    promise: Promise<string>;
    waiters: number;
}
let authenticating: Authentication | undefined;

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

async function authenticate(signal: AbortSignal) {
    const response = await checkedFetch('https://edge.microsoft.com/translate/auth', { signal });
    const token = await response.text();
    signal.throwIfAborted();
    const expiry = parseJwt(token)?.exp;
    cachedJwt = token;
    cachedJwtExp = typeof expiry === 'number' ? expiry : nowSeconds() + JWT_FALLBACK_TTL_SEC;
    return token;
}

// 认证和翻译顺序占用同一个网络名额。不同批次可复用同一次认证。
async function getJwtToken(configuredToken: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (configuredToken && isJwtValid(configuredToken)) return configuredToken;
    if (isJwtValid(cachedJwt, cachedJwtExp)) return cachedJwt;
    if (!authenticating || authenticating.controller.signal.aborted) {
        const controller = new AbortController();
        const promise = authenticate(controller.signal).finally(() => {
            if (authenticating?.controller === controller) authenticating = undefined;
        });
        authenticating = { controller, promise, waiters: 0 };
    }
    const pending = authenticating;
    pending.waiters++;
    const cancel = () => { if (--pending.waiters === 0) pending.controller.abort(); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        return await pending.promise;
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}

const microsoft = batchProvider({
    size: MICROSOFT_BATCH_MAX_ITEMS, chars: MICROSOFT_BATCH_MAX_CHARS, delay: MICROSOFT_BATCH_WINDOW_MS,
    async send({ route, signal }, collect) {
        const url = 'https://api-edge.cognitive.microsofttranslator.com/translate?from=&to=' +
            encodeURIComponent(route.to) + '&api-version=3.0&includeSentenceLength=true&textType=plain';
        for (let refresh = 0; ; refresh++) {
            const jwt = await getJwtToken(refresh ? '' : route.token, signal);
            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + jwt,
            };
            if (route.token) headers['Ocp-Apim-Subscription-Key'] = route.token;
            const texts = collect();
            try {
                const response = await checkedFetch(url, {
                    method: 'POST', headers, signal, body: JSON.stringify(texts.map(Text => ({ Text }))),
                });
                const result = await response.json();
                if (!Array.isArray(result) || result.length !== texts.length) throw new Error('微软翻译返回条数不匹配');
                return result.map(item => item.translations[0].text);
            } catch (error) {
                if (!(error instanceof NetworkError) || error.status !== 401 || refresh) throw error;
                invalidateJwt(jwt);
            }
        }
    },
});

export function resetMicrosoftStateForTest(): void {
    cachedJwt = '';
    cachedJwtExp = 0;
    authenticating = undefined;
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
