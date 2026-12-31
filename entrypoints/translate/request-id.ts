// 普通 HTTP 页面也需要独立的取消标识。后台另外用标签、frame 和 document 隔离请求。
export function nextRequestId(): string {
    return crypto.getRandomValues(new Uint32Array(4)).join('-');
}
