// 少量拉丁术语常夹在非拉丁正文中；只改变分类输入，不改变送译区间。
export function evidence(text) {
    const words = text.match(/\p{Script=Latin}+/gu) ?? [];
    const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? [];
    const cyrillic = text.match(/\p{Script=Cyrillic}/gu) ?? [];
    if (words.length && words.length <= 3 && (cjk.length >= 4 || cyrillic.length >= 8)) {
        return text.replace(/\p{Script=Latin}+/gu, ' ');
    }
    return text;
}
