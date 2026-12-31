// 只有用户主动清除本站缓存时才访问旧版网站存储。不读取或迁移旧译文。
export function clearLegacyCache() {
    try {
        const keys = Object.keys(localStorage).filter(key => key.startsWith('btcache_'));
        for (const key of keys) localStorage.removeItem(key);
        localStorage.removeItem('flLastSessionTimestamp');
    } catch { /* 有些网站禁止访问 Web Storage。 */ }
}
