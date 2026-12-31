// MAIN 与隔离世界只交换字幕正文和轨道标识，不转发签名参数。
export const MESSAGE_SOURCE = 'fl-yt-timedtext';
export const CONTROL_SOURCE = 'fl-yt-timedtext-control';
export const MAX_BODY = 8 * 1024 * 1024;

export function trackUrl(value: unknown): string {
    if (typeof value !== 'string' || !value.includes('/api/timedtext')) return '';
    try {
        const url = new URL(value, location.href);
        if (!/^https?:$/.test(url.protocol) || !/(^|\.)youtube\.com$/.test(url.hostname)
            || url.pathname !== '/api/timedtext' || !url.searchParams.get('v')) return '';
        const track = new URL('/api/timedtext', url.origin);
        for (const name of ['v', 'lang', 'tlang', 'kind', 'name', 'vss_id']) {
            const value = url.searchParams.get(name);
            if (value) track.searchParams.set(name, value);
        }
        return track.href;
    } catch {
        return '';
    }
}

export function videoId() {
    const url = new URL(location.href);
    return url.searchParams.get('v') || url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1] || '';
}
