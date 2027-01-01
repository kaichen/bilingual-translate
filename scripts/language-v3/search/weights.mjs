// 不同文字体系使用同一散列规则；词边界处不拼接 n-gram。
export const SIZE = 8192;
const re = {han: /\p{Script=Han}/u, cyr: /\p{Script=Cyrillic}/u};
export function features(text, script) {
    const out = [];
    let previous;
    for (const c of text.toLowerCase().normalize('NFC')) {
        if (!re[script].test(c)) { previous = undefined; continue; }
        const code = c.codePointAt(0);
        out.push((Math.imul(code ^ 2166136261, 16777619) >>> 0) % SIZE);
        if (previous !== undefined) {
            let h = Math.imul(previous ^ 2166136261, 16777619);
            h = Math.imul(h ^ code, 16777619);
            out.push((h >>> 0) % SIZE);
        }
        previous = code;
    }
    return out;
}
