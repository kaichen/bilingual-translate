import { CONTROL_SOURCE, MAX_BODY, MESSAGE_SOURCE, trackUrl } from './main/subtitles/bridge';

export default defineContentScript({
    matches: ['*://*.youtube.com/*'],
    world: 'MAIN',
    runAt: 'document_start',
    main() {
        const hookWindow = window as Window & { __flYtTimedtextHookPatched?: boolean };
        if (hookWindow.__flYtTimedtextHookPatched) return;
        hookWindow.__flYtTimedtextHookPatched = true;

        // 配置尚未送达时最多暂存最新一轨。关闭字幕后不再复制响应体。
        let enabled: boolean | undefined;
        let sequence = 0;
        let latest = 0;
        let early: { source: string; url: string; body: string } | undefined;
        window.addEventListener('message', event => {
            if (event.source !== window || event.origin !== location.origin
                || event.data?.source !== CONTROL_SOURCE || typeof event.data.enabled !== 'boolean') return;
            enabled = event.data.enabled;
            if (enabled && early) window.postMessage(early, location.origin);
            early = undefined;
        });
        function publish(url: string, body: string, order: number) {
            if (enabled === false || order < latest || !url || !body || body.length > MAX_BODY) return;
            // 老语言的请求可能更晚返回，不让它覆盖新选中的字幕轨。
            latest = order;
            const message = { source: MESSAGE_SOURCE, url, body };
            if (enabled === undefined) early = message;
            else window.postMessage(message, location.origin);
        }

        try {
            const send = XMLHttpRequest.prototype.send;
            XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: Parameters<typeof send>) {
                const order = ++sequence;
                if (enabled !== false) this.addEventListener('loadend', () => {
                    if (this.status !== 200 || (this.responseType && this.responseType !== 'text')) return;
                    const url = trackUrl(this.responseURL);
                    if (url) publish(url, this.responseText, order);
                }, { once: true });
                return send.apply(this, args);
            };
        } catch { /* 页面限制覆盖时继续使用原生请求 */ }

        try {
            const original = window.fetch;
            window.fetch = async function (...args: Parameters<typeof fetch>) {
                const order = ++sequence;
                const response = await original.apply(this, args);
                try {
                    if (enabled !== false && response.ok && Number(response.headers.get('content-length')) <= MAX_BODY) {
                        const url = trackUrl(response.url);
                        if (url) void response.clone().text().then(body => publish(url, body, order)).catch(() => {});
                    }
                } catch { /* 读取失败不影响页面消费原响应 */ }
                return response;
            };
        } catch { /* 保持页面原生 fetch */ }
    },
});
