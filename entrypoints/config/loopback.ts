// 先校验原始 authority，避免 URL 规范化吞掉路径、非标准 IP 或空 userinfo。
export function paceEndpoint(url: string) {
    if (typeof url !== 'string' || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?\/?$/.test(url)) return;
    try {
        const { origin, hostname, port } = new URL(url);
        if (port !== '0') return { origin, permission: 'http://' + hostname + '/*' };
    } catch { /* 端口超出范围 */ }
}

export function validPaceApi(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const api = value as Record<string, unknown>;
    return Object.keys(api).length === 3 && typeof api.enabled === 'boolean' && typeof api.apiKey === 'string'
        && typeof api.url === 'string' && !!paceEndpoint(api.url);
}
