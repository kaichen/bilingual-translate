// 只给短句提供俄乌二选一证据。长段和其他字系继续由已有模型处理。
export const width = 16384, packed = width * 3 / 4;

export function specific(text) {
    const ru = /[ёыэъ]/iu.test(text);
    const uk = /[іїєґ]/iu.test(text);
    return ru === uk ? 0 : ru ? 1 : -1;
}

export function features(text) {
    const indices = [];
    for (const word of text.toLowerCase().normalize('NFC').match(/\p{Script=Cyrillic}+/gu) ?? []) {
        const token = ' ' + word + ' ';
        for (let i = 0; i + 1 < token.length; i++) {
            let h = 2166136261;
            for (let j = i; j < Math.min(i + 5, token.length); j++) {
                h = Math.imul(h ^ token.charCodeAt(j), 16777619);
                if (j > i) indices.push((h ^ h >>> 16) & (width - 1));
            }
        }
        let h = 19;
        for (const ch of word) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
        const whole = (h ^ h >>> 16) & (width - 1);
        indices.push(whole, whole);
    }
    return indices;
}

export function encode(table, bias) {
    const scale = table.reduce((max, x) => Math.max(max, Math.abs(x)), 0) / 31;
    if (!scale || table.length !== width) throw new RangeError('无效参数');
    const bytes = new Uint8Array(packed + 8);
    for (let i = 0; i < width; i += 4) {
        let word = 0;
        for (let j = 0; j < 4; j++) word |= (Math.round(table[i + j] / scale) & 63) << (j * 6);
        const start = i / 4 * 3;
        bytes[start] = word;
        bytes[start + 1] = word >>> 8;
        bytes[start + 2] = word >>> 16;
    }
    const info = new DataView(bytes.buffer, packed);
    info.setFloat32(0, scale, true);
    info.setFloat32(4, bias, true);
    return bytes;
}

export function create(bytes) {
    if (bytes.byteLength !== packed + 8) throw new RangeError('俄乌短句权重长度不符');
    const info = new DataView(bytes.buffer, bytes.byteOffset + packed, 8);
    const scale = info.getFloat32(0, true), bias = info.getFloat32(4, true);
    return (text, previous, offset = .5) => {
        if (!['ru', 'uk'].includes(previous.lang)) return previous;
        let signed = 64 * specific(text);
        if (!signed) {
            const ids = features(text);
            if (!ids.length) return previous;
            let sum = 0;
            for (const i of ids) {
                const start = (i >>> 2) * 3;
                const word = bytes[start] | bytes[start + 1] << 8 | bytes[start + 2] << 16;
                const value = word >>> ((i & 3) * 6) & 63;
                sum += value < 32 ? value : value - 64;
            }
            signed = bias + offset + sum * scale / Math.sqrt(ids.length);
        }
        return {...previous, signed, lang: signed >= 0 ? 'ru' : 'uk', margin: Math.abs(signed)};
    };
}
