// 两种模型共用的文本边界与 UTF-16 散列。
export function boundaries(text, hints) {
    const cuts = new Set([0, text.length]);
    for (const h of hints) { cuts.add(h.start); cuts.add(h.end); }
    // 句终标点和换行是通用文本边界；保留标点在前一段。
    for (const m of text.matchAll(/[。！？!?\n]+\s*|\.\s+(?=\p{Lu})/gu)) {
        const at = m.index + m[0].length;
        if (at < text.length) cuts.add(at);
    }
    // 相邻不同文字体系的完整片段可独立处理，避免把短品牌名拆出来。
    for (const m of text.matchAll(/(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,})(?=[A-Za-z]{4,})|(?:[A-Za-z]{4,})(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,})/gu)) {
        cuts.add(m.index + m[0].length);
    }
    return [...cuts].sort((a, b) => a - b);
}


export function grams(clean, callback) {
    for (const n of [2, 3]) for (let i = 0; i <= clean.length - n; i++) {
        let h = 2166136261;
        for (let j = i; j < i + n; j++) {
            const c = clean.charCodeAt(j);
            h = Math.imul(h ^ (c & 255), 16777619);
            h = Math.imul(h ^ (c >>> 8), 16777619);
        }
        callback(h >>> 0);
    }
}

export function shouldSend(lang, {to, sources}) {
    return lang !== to && (!sources.length || sources.includes(lang));
}

// 调用方可注入任意分类器，调用数由分类器按实际前向次数提供。
export function makeModel(classify, split = boundaries) {
    return {
        identify({text, page, local}) { return classify(text, page, local).lang; },
        predict({text, to, sources, page, local, hints}) {
            const cuts = split(text, hints), ranges = [], policy = {to, sources};
            let calls = 0;
            for (let i = 0; i + 1 < cuts.length; i++) {
                const start = cuts[i], end = cuts[i + 1], part = text.slice(start, end);
                if (!/\p{L}/u.test(part)) continue;
                const hint = hints.find(h => h.start <= start && h.end >= end)?.lang;
                const result = classify(part, page, hint ?? local, policy);
                calls += result.nn;
                if (result.send ?? shouldSend(result.lang, policy)) ranges.push([start, end]);
            }
            return {ranges, nn: calls};
        },
    };
}
