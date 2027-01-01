// 先尊重 DOM 快照。缺边界时只拆分能独立成句的异语片段。
import { partitions } from '../language/v2/search/model.mjs';
import { letters } from './evidence.mjs';
import { latin } from './latin.mjs';

const script = lang => latin.includes(lang) ? 'latin' : ['ru', 'uk'].includes(lang) ? 'cyr' : lang;
const east = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function substantial(part) {
    return east.test(part) ? letters(part) >= 4 : (part.match(/\p{L}+/gu) ?? []).length >= 4 && letters(part) >= 12;
}

// 句内夹用另一种文字后通常会切回。只有一次转换且两侧足够长时才把它当作边界。
function scriptEdge(text) {
    let previous, edge;
    for (const {0: ch, index} of text.matchAll(/\p{L}/gu)) {
        const next = /\p{Script=Latin}/u.test(ch) ? 1 : /\p{Script=Cyrillic}/u.test(ch) ? 2 : east.test(ch) ? 3 : 4;
        if (previous && next !== previous) {
            if (edge) return;
            edge = index;
        }
        previous = next;
    }
    if (!edge) return;
    const left = text.slice(0, edge);
    if (/[,;:，；：\p{Ps}\p{Pi}]\s*$/u.test(left) ||
        (/\p{Script=Latin}$/u.test(left) && /\p{Script=Hangul}/u.test(text[edge]))) return;
    if (substantial(left) && substantial(text.slice(edge))) return edge;
}

export function boundaries({text, hints = [], slots = []}, infer) {
    if (slots.length || hints.length) return partitions(text, hints, slots);
    const full = [0, text.length];
    if (/[^\p{Script=Latin}\P{L}]/u.test(text)) {
        const edge = scriptEdge(text);
        if (edge) return [0, edge, text.length];
    }
    const all = partitions(text);
    const cuts = all.filter((at, i) => !i || i === all.length - 1 || /\p{L}/u.test(text.slice(at, all[i + 1])));
    if (cuts.length <= 2) return full;
    const length = letters(text);
    if (cuts.length > 6 && length >= 60) return full;
    const out = [0];
    let prev;
    for (let i = 1; i < cuts.length; i++) {
        const left = cuts[i - 1], right = cuts[i];
        const part = text.slice(left, right);
        const result = infer(part);
        if (!result.length) continue;
        if (prev && result.lang && prev.lang && prev.lang !== result.lang) {
            const prefix = text.slice(0, left);
            const sentence = /[.!?。！？\n][^\p{L}]*$/u.test(prefix) &&
                (!/\.\p{Ll}/u.test(prefix.slice(-1) + part.slice(0, 1)) || length >= 60) &&
                !/(?:^|\s)\p{Lu}\.\s*$/u.test(prefix) && !/^\s*[\p{Pe}\p{Pf}]/u.test(part);
            const cross = script(result.lang) !== script(prev.lang);
            const gap = Math.min(prev.margin, result.margin);
            const size = Math.min(prev.length, result.length);
            const distinct = cross && substantial(prefix) && substantial(part) && gap > 2.5 &&
                !/\p{Ll}\p{Script=Han}/u.test(prefix.slice(-1) + part.slice(0, 1));
            const hard = /(?:\n|[.!?。！？]\s+[—/|])\s*$/u.test(prefix);
            const enough = result => result.scores && result.coverage >= .55;
            const cleanChange = cross && !(east.test(prefix) && east.test(part)) ||
                (enough(prev) && enough(result) && size >= 15);
            const split = hard || (sentence && (cross || size >= 7) && gap > .5) || (distinct && length < 95);
            const simple = cuts.length === 3 || (cross && length < 120);
            if (split && (length < 60 || hard || (cleanChange && gap >= 3 && size >= 5 && simple))) out.push(left);
        }
        prev = result;
    }
    out.push(text.length);
    return out;
}
