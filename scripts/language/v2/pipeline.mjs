import { partitions, create as makeShort } from './search/model.mjs';
import { create as guarded } from './search/short.mjs';
import { evidence } from '../search/evidence.mjs';
import { linearClassifier } from './linear.mjs';
import { recognize, sendParagraph } from './paragraph.mjs';
import { vocabulary } from './vocabulary.mjs';

const letters = text => (text.match(/\p{L}/gu) ?? []).length;
const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const script = c => /\p{Script=Latin}/u.test(c) ? 1 : /\p{Script=Cyrillic}/u.test(c) ? 2 : eastAsian.test(c) ? 3 : 4;

// 只有一次字系变化才可能形成两个独立文本。句中插入术语一般有两次变化。
function scriptEdge(text) {
    if (!/[^\p{Script=Latin}\P{L}]/u.test(text)) return;
    let previous, edge;
    for (const m of text.matchAll(/\p{L}/gu)) {
        const next = script(m[0]);
        if (previous && next !== previous) {
            if (edge) return;
            edge = m.index;
        }
        previous = next;
    }
    return edge;
}

function substantial(text) {
    return eastAsian.test(text) ? letters(text) >= 4 : letters(text) >= 15 && (text.match(/\p{L}+/gu) ?? []).length >= 4;
}

export function boundaries({text, hints = [], slots = []}, infer, profile) {
    if (slots.length || hints.length) return partitions(text, hints, slots);
    const edge = scriptEdge(text);
    if (edge && substantial(text.slice(0, edge)) && substantial(text.slice(edge))) return [0, edge, text.length];
    const cuts = partitions(text);
    if (cuts.length <= 2) return cuts;
    const n = letters(text);
    if (n < 24) return cuts;
    const whole = [0, text.length], long = n >= 60;
    let previous, border, changes = 0;
    for (let i = 0; i + 1 < cuts.length; i++) {
        const part = text.slice(cuts[i], cuts[i + 1]), size = letters(part);
        if (!size) continue;
        const {lang, scores} = infer(evidence(part));
        if (!scores) return long ? whole : cuts;
        const [first, second] = [...scores].sort((a, b) => b - a);
        if (first - second < (long ? 2 : 1.5) || (long && size < 4)) return long ? whole : cuts;
        if (previous && previous !== lang) {
            changes++;
            border = cuts[i];
        }
        previous = lang;
    }
    // 同语相邻句一起判断。无结构的长文只有在语言切换清晰时才切分，避免误切缩写和引文。
    if (!changes) return whole;
    if (!long) return cuts;
    if (changes !== 1) return whole;
    const left = text.slice(0, border), right = text.slice(border);
    if (edge && letters(text.slice(Math.min(edge, border), Math.max(edge, border))) === 0) return [0, border, text.length];
    if (!/[.!?。！？][^\p{L}]*$/u.test(left) || /(?:^|\s)\p{Lu}\.\s*$/u.test(left) ||
        /^\s*[\p{Pe}\p{Pf}]/u.test(right) ||
        Math.min(letters(left), letters(right)) < Math.min(18, n * .12)) return whole;
    // 推断的句界不能绕开长段落的开放集检查。显式 DOM 边界不受此约束。
    if (profile && [left, right].some(t => letters(t) >= 20 && !recognize(t, infer(t), profile).lang)) return whole;
    return [0, border, text.length];
}

export function compose(short, infer, profile, checkReferences = true) {
    return {
        predict(input) {
            const {text, to, sources = [], page, local, hints = [], slots = []} = input;
            const cuts = boundaries(input, infer, profile);
            const ranges = [];
            let nn = 0;
            for (let i = 0; i + 1 < cuts.length; i++) {
                const start = cuts[i], end = cuts[i + 1];
                const part = text.slice(start, end), n = letters(part);
                if (!n) continue;
                const covers = slot => slot.start <= start && slot.end >= end;
                const hint = slots.find(covers)?.lang ?? hints.find(covers)?.lang ?? local;
                if (n >= 60) {
                    const verdict = recognize(part, infer(part, page, hint), profile, checkReferences);
                    if (sendParagraph(verdict, input)) ranges.push([start, end]);
                    continue;
                }
                // 页面、局部声明和文字证据一致时，避免把短标题再次送译。
                if (hint === to && page === to && n >= 2) {
                    const result = infer(part, page, hint);
                    if (result.lang === to) {
                        const [first, second] = [...result.scores].sort((a, b) => b - a);
                        if (first - second >= 2) continue;
                    }
                }
                const result = short.predict({text: part, page, local: hint, to, sources,
                    hints: [], slots: [{start: 0, end: part.length}]});
                nn += result.nn;
                if (result.ranges.length) ranges.push([start, end]);
            }
            return {ranges, nn};
        },
    };
}

export function create(api, name = 'han3', checkReferences = true) {
    const infer = linearClassifier();
    const short = ['safe7', 'safe8', 'nn'].includes(name) ? guarded(api, name, {linear:infer}) : makeShort(api, name, infer);
    return compose(short, infer, vocabulary(), checkReferences);
}
