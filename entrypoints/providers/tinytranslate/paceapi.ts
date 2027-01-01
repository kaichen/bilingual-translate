import { paceEndpoint } from '../../config/loopback';
import type { Config } from '../../config/model';
import type { LocalModelSettings } from './types';
import { requiredPacks } from './lang';

type PaceApi = Config['tinyTranslatePaceApi'];

async function request(api: PaceApi, signal: AbortSignal, body?: string) {
    const endpoint = paceEndpoint(api.url);
    if (!api.enabled || !endpoint || !api.apiKey ||
        !await chrome.permissions.contains({ origins: [endpoint.permission] })) return;
    const response = await fetch(endpoint.origin + '/v1/translate' + (body ? '' : '/status'), {
        method: body ? 'POST' : 'GET', body, signal,
        redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + api.apiKey, 'Content-Type': 'application/json' },
    });
    if (response.ok) {
        const result = await response.json();
        signal.throwIfAborted();
        return result;
    }
}

export async function paceReady(api: PaceApi, settings: LocalModelSettings): Promise<boolean> {
    try {
        const status = await request(api, AbortSignal.timeout(2000));
        const packs = requiredPacks(settings.sources, settings.to);
        return status?.ready === true && packs.length > 0 && packs.every(pack =>
            pack.kind === 'in' ? status.sources.includes(pack.lang) :
            pack.kind === 'out' ? status.targets.includes(pack.lang) : true);
    } catch { return false; }
}

export async function paceTranslate(api: PaceApi, job: {
    src: string; tgt: string; beam: number; ctrlMask: number; timeout?: number;
}, input: string | string[], isHtml: boolean, signal: AbortSignal) {
    try {
        const { src, tgt, beam, ctrlMask } = job;
        const batch = Array.isArray(input);
        const body = JSON.stringify({ src, tgt, beam, ctrl_mask: ctrlMask, is_html: isHtml,
            ...(batch ? { texts: input } : { text: input }) });
        const deadline = AbortSignal.timeout(Math.min(job.timeout || 2000, 2000));
        const result = await request(api, AbortSignal.any([signal, deadline]), body);
        const texts: unknown = batch ? result?.translations : [result?.translation];
        if (Array.isArray(texts) && texts.length === (batch ? input.length : 1) &&
            texts.every(value => typeof value === 'string' && value.trim())) return texts as string[];
    } catch { /* 回环服务不可用时保留浏览器本地路径。 */ }
}
