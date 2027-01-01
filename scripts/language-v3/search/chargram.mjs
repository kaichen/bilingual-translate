// 按文字体系统计连续 1–3 字，三种长度使用独立散列空间。
export const SIZE = 16384;
const scripts = { han: /\p{Script=Han}/u, cyr: /\p{Script=Cyrillic}/u };
export function features(text, script) {
    const out = [], history = [];
    for (const c of text.toLowerCase().normalize('NFC')) {
        if (!scripts[script].test(c)) {
            history.length = 0;
            continue;
        }
        history.push(c.codePointAt(0));
        if (history.length > 3)
            history.shift();
        for (let n = 1; n <= history.length; n++) {
            let hash = 2166136261;
            for (let i = history.length - n; i < history.length; i++)
                hash = Math.imul(hash ^ history[i], 16777619);
            const offset = n === 1 ? 0 : n === 2 ? 4096 : 12288;
            const width = n === 2 ? 8192 : 4096;
            out.push(offset + (hash >>> 0) % width);
        }
    }
    return out;
}
