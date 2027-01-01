import { LANGS } from '../language/search/code.mjs';

// 大写标识符会在多种语言中沿用同一写法，不把它当成普通拉丁单词。
export const identifier = text => text.length <= 40 && /^[\x00-\x7f]+$/u.test(text) &&
    !/[a-z]/u.test(text) && /[A-Z]/u.test(text) && /\d/u.test(text);

export function supported(bytes) {
    if (bytes.byteLength !== LANGS.length * 2) throw new RangeError('标识符词形统计长度不符');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const counts = LANGS.map((_, i) => view.getUint16(2 * i, true));
    const max = Math.max(...counts);
    if (!max) throw new Error('缺少标识符统计');
    return new Set(LANGS.filter((_, i) => counts[i] * 2 >= max));
}
