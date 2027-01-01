// 按完整单词提取字形。推断和训练共享分词、散列与长度归一化。
export const latin = ['en', 'fr', 'de', 'es', 'it', 'pt'];
export const width = 32768, classes = latin.length;
export const words = text => text.toLowerCase().normalize('NFC').match(/\p{Script=Latin}+/gu) ?? [];

export function hashWord(word) {
    let h = 19260817;
    for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
    return (h ^ h >>> 16) >>> 0;
}

export function features(tokens) {
    const ids = [];
    for (const token of tokens) {
        const word = ' ' + token + ' ';
        for (let i = 0; i < word.length; i++) {
            let h = 2166136261;
            for (let j = i; j < Math.min(i + 4, word.length); j++) {
                h = Math.imul(h ^ word.charCodeAt(j), 16777619);
                if (j > i) ids.push((h ^ h >>> 16) & (width - 1));
            }
        }
        const whole = hashWord(token) & (width - 1);
        ids.push(whole, whole, whole);
    }
    return ids;
}

export function forward(ids, table, bias, scores) {
    scores.fill(0);
    for (let i = 0; i < ids.length; i++) {
        const start = ids[i] * classes;
        for (let k = 0; k < classes; k++) scores[k] += table[start + k];
    }
    const scale = 1 / Math.sqrt(ids.length || 1);
    for (let k = 0; k < classes; k++) scores[k] = scores[k] * scale + bias[k];
    return scores;
}

// 分类只需各语种的相对分差。每个特征保留五个 Helmert 对比和一个公用量程，各占 4 位。
// 第 j 个对比是当前系数减前 j 个系数的均值，平方误差按 j/(j+1) 加权。
const ranges = [.23, .34, .5, .73, 1, 1.45, 2, 3, 4, 5.5, 7, 10, 13, 17, 22, 28];
const packed = width * 3;

export function encode(table, bias) {
    const bytes = new Uint8Array(packed + classes * 4);
    const contrasts = new Float64Array(classes);
    for (let i = 0; i < width; i++) {
        const start = i * classes;
        let sum = table[start];
        for (let k = 1; k < classes; k++) {
            contrasts[k] = table[start + k] - sum / k;
            sum += table[start + k];
        }
        let best = Infinity, code = 0;
        for (const [index, range] of ranges.entries()) {
            const scale = range / 7;
            let bits = index, error = 0;
            for (let k = 1; k < classes; k++) {
                const q = Math.max(-8, Math.min(7, Math.round(contrasts[k] / scale)));
                error += (contrasts[k] - q * scale) ** 2 * k / (k + 1);
                bits |= (q & 15) << (k * 4);
            }
            if (error < best) {
                best = error;
                code = bits;
            }
        }
        bytes[i * 3] = code;
        bytes[i * 3 + 1] = code >>> 8;
        bytes[i * 3 + 2] = code >>> 16;
    }
    const meta = new DataView(bytes.buffer, packed);
    for (let k = 0; k < classes; k++) meta.setFloat32(k * 4, bias[k], true);
    return bytes;
}

export function classifier(bytes) {
    if (bytes.byteLength !== packed + classes * 4) throw new RangeError('拉丁字形权重长度不符');
    const meta = new DataView(bytes.buffer, bytes.byteOffset + packed, classes * 4);
    const bias = Float32Array.from(latin, (_, k) => meta.getFloat32(k * 4, true));
    return tokens => {
        const ids = features(tokens);
        const scores = new Float64Array(classes);
        for (const id of ids) {
            const i = id * 3;
            const code = bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16;
            const scale = ranges[code & 15] / 7;
            for (let k = 1; k < classes; k++) {
                const q = (code >>> (k * 4)) & 15;
                scores[k] += (q >= 8 ? q - 16 : q) * scale;
            }
        }
        // 先累加再还原，避免在内存中展开整张表。以首个通道为零点。
        const norm = 1 / Math.sqrt(ids.length || 1);
        let mean = 0;
        for (let k = 0; k < classes; k++) {
            const delta = scores[k] * norm;
            scores[k] = delta + mean + bias[k];
            mean += delta / (k + 1);
        }
        return scores;
    };
}
