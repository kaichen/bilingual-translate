import { hasLetter } from '../utils/lang-detect';

// 只认显式前缀，避免把 Node.js、U.S.A 等正文当成网址。始终截取原串，不做 URL 规范化。
const url = /\b(?:https?:\/\/|www\.)[^\s<>"“”‘’「」『』（）⟦⟧，。！？；：、]+/i;
const urlPattern = new RegExp(url.source, 'gi');
const singleUrl = new RegExp('^' + url.source + '$', 'i');
const marker = /⟦\/?(\d+)⟧/g;

export function isUrlOnly(text: string): boolean {
    return singleUrl.test(text.trim());
}

export function languageSample(text: string): string {
    return text.replace(urlPattern, ' ').replace(marker, ' ');
}

// 去掉句末标点和外层括号，保留 Wikipedia 路径内的成对括号、查询串和片段。
function urlEnd(raw: string): number {
    let end = raw.length;
    const extra: Record<string, number> = {};
    while (end) {
        const last = raw[end - 1];
        const bracket = ')]}'.indexOf(last);
        if (bracket !== -1) {
            extra[last] ??= raw.split(last).length - raw.split('([{'[bracket]).length;
            if (extra[last]-- <= 0) break;
        } else if (!/[.,;:!?']/.test(last)) break;
        end--;
    }
    return end;
}

// 链接文字本身就是网址时，连同成对编号一起保留。普通链接仍翻译其文字。
function markedUrl(token: string) {
    const start = token.indexOf('⟦');
    if (start === -1) return;
    const end = token.lastIndexOf('⟧') + 1;
    const link = token.slice(start, end);
    if (/^⟦(\d+)⟧.*⟦\/\1⟧$/.test(link) && isUrlOnly(link.replace(marker, ''))) return link;

    // wbr 或 span 可能把网址分开。去掉编号后识别，再从原串取出包含编号的完整范围。
    const visible = token.replace(marker, '');
    const match = url.exec(visible);
    if (!match) return;
    const length = urlEnd(match[0]);
    if (token.includes(match[0].slice(0, length))) return;
    const suffix = visible.length - match.index - length;
    return token.slice(Math.min(start, match.index), Math.max(end, token.length - suffix));
}

// 先占位再切长段、查缓存和合批。每次调用单独保管网址，不让相同句式的并发请求互串。
export async function translateWithProtectedUrls(text: string, translate: (text: string) => Promise<string>): Promise<string> {
    if (!url.test(text) && !(text.includes('⟦') && url.test(text.replace(marker, '')))) return translate(text);
    const reserved = new Set(Array.from(text.matchAll(marker), m => m[1]));
    const urls = new Map<string, string>();
    let id = 1;
    function save(value: string) {
        while (reserved.has(String(id))) id++;
        const key = '⟦' + id++ + '⟧';
        urls.set(key, value);
        return key;
    }

    function mask(raw: string) {
        const end = urlEnd(raw);
        return save(raw.slice(0, end)) + raw.slice(end);
    }
    const inline = !reserved.size ? text : text.replace(/[^\s，。！？；：、]+/g, token => {
        const link = markedUrl(token);
        return link ? token.replace(link, () => save(link)) : token;
    });
    const masked = inline.replace(urlPattern, mask);
    if (!urls.size) return translate(text);
    if (!hasLetter(masked)) return text;

    const result = await translate(masked);
    const remaining = new Set(urls.keys());
    let valid = true;
    const restored = result.replace(marker, (token, n) => {
        if (reserved.has(n)) return token;
        if (!remaining.delete(token)) valid = false;
        return urls.get(token) ?? token;
    });
    if (valid && !remaining.size && !/[⟦⟧]/.test(result.replace(marker, ''))) return restored;

    // 机翻可能丢号、重复或改写编号。仅重译原文中的文字片段，按原序拼回网址和 DOM 编号。
    const parts = masked.split(/(⟦\/?\d+⟧)/g);
    for (let i = 0; i < parts.length; i += 2) {
        const core = parts[i].trim();
        if (hasLetter(core)) {
            const translated = await translate(core);
            if (!translated.trim() || /[⟦⟧]/.test(translated)) return text;
            parts[i] = parts[i].replace(core, () => translated);
        }
    }
    return parts.map((part, i) => i % 2 ? urls.get(part) ?? part : part).join('');
}
