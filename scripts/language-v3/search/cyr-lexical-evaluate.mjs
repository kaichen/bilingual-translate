// 仅对开放 UI/散文非拉丁主体短段做配对对照；不向模型传入标签。
import { openCases } from '../../language/v2/banks.mjs';
import { evaluate } from '../../language/evaluate.mjs';
import { create as classifier } from './nonlatin-final.mjs';
import { create as correction } from './cyr-lexical.mjs';
const infer = classifier(), adjust = correction();
const seeds = [4701, 5701, 6701, 7701];
for (const seed of seeds)
    for (const [source, offset] of [['ui', 0], ['prose', 1]]) {
        const cases = openCases(source, seed + offset).filter(({ input: { text } }) => {
            const n = (text.match(/\p{L}/gu) ?? []).length;
            const non = (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/gu) ?? []).length;
            const lat = (text.match(/\p{Script=Latin}/gu) ?? []).length;
            return n < 60 && non >= 2 && non * 2 >= lat;
        });
        const make = useCorrection => ({ predict(input) {
                let x = infer(input.text, input.page, input.local);
                if (useCorrection)
                    x = adjust(input.text, x);
                const skip = x.lang && ((x.lang === input.to && x.margin > .1) || (x.lang !== input.to && input.sources.length && !input.sources.includes(x.lang) && x.margin > .3));
                return { ranges: skip ? [] : [[0, input.text.length]], nn: 0 };
            } });
        const base = evaluate(cases, make(false)), candidate = evaluate(cases, make(true), base.outcomes);
        console.log(JSON.stringify({ seed, source, base: base.report.total, candidate: candidate.report.total, p99: candidate.report.latencyUs.p99 }));
    }
