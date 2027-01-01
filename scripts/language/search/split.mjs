import { boundaries } from './common.mjs';

// 文本中完整句子的标点、换行和相邻文字体系都可提供切分线索。
export function split(text, hints, mode = 'split') {
    const cuts = new Set(boundaries(text, hints));
    for (const m of text.matchAll(/[。！？!?]+\s*(?=\p{L})|(?<=\p{L})\.\s*(?=\p{L})/gu)) {
        cuts.add(m.index + m[0].length);
    }
    // 跨文字体系时只拆分有足够上下文的片段，单个英文术语保留在句中。
    const cjk = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]';
    const latin = '[\\p{Script=Latin}]';
    const re = new RegExp(`(?:${cjk}{2,})\\s+(?=${latin}{3,}\\s+${latin}{2,})|(?:${latin}{3,}\\s+${latin}{2,})\\s+(?=${cjk}{2,})`, 'gu');
    for (const m of text.matchAll(re)) cuts.add(m.index + m[0].length);
    if (mode === 'sentences' || mode === 'refined') {
        const substantial = part => {
            const words = part.match(/\p{Script=Latin}+/gu) ?? [];
            const ideographs = part.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? [];
            const cyrillic = part.match(/\p{Script=Cyrillic}+/gu) ?? [];
            return words.length >= 4 || ideographs.length >= 4 || cyrillic.length >= 3;
        };
        for (const m of text.matchAll(/\s+[\p{Pd}\p{Ps}\p{Pe}/|:;]\s+/gu)) {
            if (substantial(text.slice(0, m.index)) && substantial(text.slice(m.index + m[0].length))) cuts.add(m.index + m[0].length);
        }
    }

    if (mode === 'refined') {
        // 中文等文字中的拉丁人名是句内词，不视作独立句子。
        for (const m of text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}([A-Za-z]{4,})(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,})/gu)) {
            const start = m.index + m[0].length - m[1].length;
            if (!hints.some(h => h.start === start || h.end === start)) cuts.delete(start);
            if (!hints.some(h => h.start === start + m[1].length || h.end === start + m[1].length)) cuts.delete(start + m[1].length);
        }
        // 带空格的短语也留在正文内，显式标注的区间仍然单独处理。
        const re = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}\s+([A-Za-z]{2,}(?:\s+[A-Za-z]{2,}){0,2})\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,})/gu;
        for (const m of text.matchAll(re)) {
            const termStart = m.index + m[0].indexOf(m[1]);
            const afterTerm = m.index + m[0].length;
            for (const cut of [termStart, afterTerm]) {
                if (!hints.some(h => h.start === cut || h.end === cut)) cuts.delete(cut);
            }
        }
    }
    return [...cuts].sort((a,b) => a-b);
}
