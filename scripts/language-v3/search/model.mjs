// 字符统计与注入式线性模型对照，所有决策只读取单段可观察输入。
import { readFileSync } from 'node:fs';
import { makeModel } from '../../language/v2/search/model.mjs';
import { LANGS } from '../../language/search/code.mjs';
import { features, SIZE } from './weights.mjs';

const base = {coherent:true, coherentMin:100, scriptBias:true, alpha:true, openLimit:1.5,
    adaptive:true, shortGap:5, shortSourceGap:2.5, hanGap:3.5};
export function create(linear, name = 'base', suppliedWeights) {
    const m = /^(base|han|cyr|both)(?:-(\d+(?:\.\d+)?))?$/.exec(name);
    if (!m) throw new Error('未知候选');
    const factor = m[2] ? Number(m[2]) : 1;
    const weights = m[1] === 'base' ? undefined : suppliedWeights ?? new Int8Array(readFileSync('.agents/out/language-v3/search/pairs.bin'));
    if (weights && weights.length !== SIZE * 2) throw new Error('权重长度不符');
    const adjusted = (text, page, local) => {
        const result = linear(text, page, local);
        if (!weights || !result.scores) return result;
        const scores = Float64Array.from(result.scores);
        for (const [script, a, b, offset] of [['han','zh-Hans','ja',0], ['cyr','ru','uk',SIZE]]) {
            if (m[1] !== 'both' && m[1] !== script) continue;
            const f = features(text, script);
            if (f.length < 2) continue;
            const delta = f.reduce((sum, i) => sum + weights[offset+i], 0) / (12 * Math.sqrt(f.length));
            scores[LANGS.indexOf(a)] += factor * delta / 2;
            scores[LANGS.indexOf(b)] -= factor * delta / 2;
        }
        let best = 0;
        for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
        return {...result, scores, lang: LANGS[best]};
    };
    const model = makeModel(adjusted, undefined, base);
    return input => {
        const text = input.text ?? '';
        if (!text || !/\p{L}/u.test(text)) return false;
        return model.predict({...input, text, hints: input.hints ?? [], slots: [{start:0,end:text.length}]}).ranges.length > 0;
    };
}
