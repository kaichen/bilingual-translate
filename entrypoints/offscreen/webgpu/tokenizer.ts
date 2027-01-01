const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const bytePiece = /^<0x([\da-fA-F]{2})>$/;
const reserved = 119;

export class Tokenizer {
    private readonly ids = new Map<string, number>();
    private readonly bytes = new Uint32Array(256).fill(3);
    private readonly symbols: number[] = [];
    private readonly known = new Set<string>();
    private maxBytes = 1;

    constructor(private readonly pieces: string[], private readonly scores: Float32Array, private readonly flags: number) {
        pieces.forEach((piece, id) => {
            this.ids.set(piece, id);
            const byte = bytePiece.exec(piece);
            if (id >= reserved && !byte) {
                for (const ch of piece) if (ch > '\x7f' && ch !== '▁') this.known.add(ch);
            }
            if (id >= 4 && id < reserved && piece) this.symbols.push(id);
            else if (byte) this.bytes[parseInt(byte[1], 16)] = id;
            else this.maxBytes = Math.max(this.maxBytes, utf8.encode(piece).length);
        });
        this.symbols.sort((a, b) => pieces[b].length - pieces[a].length);
    }

    hasChar(ch: string) {
        return ch <= '\x7f' || this.known.has(ch);
    }

    private segment(text: string, out: number[]) {
        const chars = Array.from(text);
        const score = new Float64Array(chars.length + 1).fill(-Infinity);
        const prev = new Uint32Array(score.length);
        const ids = new Int32Array(score.length).fill(-1);
        score[0] = 0;
        for (let i = 0; i < chars.length; i++) {
            let key = '', matched = false, size = 0;
            for (let j = i + 1; j <= chars.length; j++) {
                const cp = chars[j - 1].codePointAt(0)!;
                size += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
                if (size > this.maxBytes) break;
                key += chars[j - 1];
                const id = this.ids.get(key);
                if (id === undefined || id < reserved) continue;
                matched = true;
                const next = score[i] + this.scores[id];
                if (next > score[j]) {
                    score[j] = next;
                    prev[j] = i;
                    ids[j] = id;
                }
            }
            if ((!matched || score[i + 1] === -Infinity) && score[i] - 100 > score[i + 1]) {
                score[i + 1] = score[i] - 100;
                prev[i + 1] = i;
                ids[i + 1] = -1;
            }
        }
        const rev: number[] = [];
        for (let i = chars.length; i; i = prev[i]) {
            if (ids[i] >= 0) rev.push(ids[i]);
            else for (const b of utf8.encode(chars[i - 1]).reverse()) rev.push(this.bytes[b]);
        }
        for (let i = rev.length - 1; i >= 0; i--) out.push(rev[i]);
    }

    encode(text: string) {
        const legacy = this.flags & 4;
        if (legacy) text = text.replace(/^[ \t]+|[ \t]+$/g, '');
        const out: number[] = [];
        let start = 0;
        const plain = (end: number, last: boolean) => {
            let s = text.slice(start, end);
            if (legacy) {
                s = s.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[ \t　]+/g, ' ');
                if (!start) s = s.replace(/^ /, '');
                if (last) s = s.replace(/[ ▁]$/, '');
            }
            s = s.replace(/ /g, '▁');
            if (!start && (s || !last) && !s.startsWith('▁')) s = '▁' + s;
            this.segment(s, out);
        };
        for (let i = text.indexOf('<'); i >= 0; i = text.indexOf('<', i + 1)) {
            const id = this.symbols.find(k => text.startsWith(this.pieces[k], i));
            if (id === undefined) continue;
            if (i > start) plain(i, false);
            else if (!start && this.ids.has('▁')) out.push(this.ids.get('▁')!);
            out.push(id);
            start = i + this.pieces[id].length;
            i = start - 1;
        }
        if (start < text.length) plain(text.length, true);
        return out;
    }

    decode(ids: number[]) {
        let result = '';
        const bytes: number[] = [];
        const flush = () => {
            if (bytes.length) result += decoder.decode(Uint8Array.from(bytes));
            bytes.length = 0;
        };
        for (const id of ids) {
            if (id < 4 || id >= this.pieces.length) continue;
            const piece = this.pieces[id];
            const byte = bytePiece.exec(piece);
            if (byte) bytes.push(parseInt(byte[1], 16));
            else {
                flush();
                result += piece;
            }
        }
        flush();
        return result.replace(/▁/g, ' ').replace(/^ /, '');
    }
}

// 只接受宿主 markup.ts 发出的平坦锚点。遇到无法无损还原的输入或输出，交给 WASM。
export function prepareText(input: string, html: boolean) {
    const slots = new Map<string, string>();
    let paired = 0, atomic = 0;
    const fallback = () => { throw Error('WebGPU 需要 WASM 实体处理'); };
    let text = input.replace(/\r\n?/g, '\n')
        .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f]/g, ' ')
        .replace(/[\u00ad\u034f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, '');
    if (/\p{Extended_Pictographic}|<[/]?(?:nl|[aue]\d+)>/u.test(text)) fallback();
    if (html) {
        const pattern = /<a href="(?:m\d+_)?\d+"(?:\s*\/>|>[^<>]*<\/a>)/g;
        if (/[<>]/.test(text.replace(pattern, ''))) fallback();
        text = text.replace(pattern, full => {
            if (full.endsWith('/>')) {
                const tag = '<u' + atomic++ + '>';
                slots.set(tag, full);
                return tag;
            }
            const index = paired++, end = full.indexOf('>') + 1;
            const open = '<a' + index + '>', close = '</a' + index + '>';
            slots.set(open, full.slice(0, end));
            slots.set(close, '</a>');
            return open + full.slice(end, -4) + close;
        });
        if (paired + atomic > 16) fallback();
    }
    return {
        text: text.replace(/\n/g, '<nl>'),
        restore(raw: string) {
            const decoded = raw.replace(/<nl>/g, '\n');
            if (!html) return decoded;
            let active = '';
            const seen = new Set<string>();
            const result = decoded.replace(/<[^<>]*>|[<>]/g, tag => {
                if (!slots.has(tag) || seen.has(tag)) fallback();
                seen.add(tag);
                if (tag.startsWith('</')) {
                    if (active !== tag) fallback();
                    active = '';
                } else if (active) fallback();
                else if (tag.startsWith('<a')) active = '</' + tag.slice(1);
                return slots.get(tag)!;
            });
            if (active || seen.size !== slots.size) fallback();
            return result;
        },
    };
}
