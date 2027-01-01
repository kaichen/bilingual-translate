// 只评估开放开发数据。--lo 为独立诊断；不得把它用于训练或调参。
import { openCases } from '../../language/v2/banks.mjs';
import { office } from '../validation.mjs';
import { baseline, evaluate, production } from '../../language/evaluate.mjs';
import { linearClassifier } from '../../language/v2/linear.mjs';
import { create as v2 } from './model.mjs';
import { create } from './nonlatin-final.mjs';
const api = await production('utils/common.ts'), base = v2(linearClassifier('domain'), 'base'), detect = create();
const seed = Number(process.env.V3_SEED ?? 4701);
const sources = process.argv.includes('--lo') ? [['lo', 500]] : [['ui', 0], ['prose', 1]];
for (const [source, offset] of sources) {
    const rows = source === 'lo' ? office(seed + offset) : openCases(source, seed + offset);
    const cases = rows.filter(({ input: { text } }) => {
        const n = (text.match(/\p{L}/gu) ?? []).length;
        const nonlatin = (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/gu) ?? []).length;
        const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
        return n < 60 && nonlatin >= 2 && nonlatin * 2 >= latin;
    });
    const b = evaluate(cases, baseline(api));
    console.log(JSON.stringify({ source, name: 'B0', total: b.report.total, p99: b.report.latencyUs.p99 }));
    const original = { predict(input) { return { ranges: base(input) ? [[0, input.text.length]] : [], nn: 0 }; } };
    const ref = evaluate(cases, original, b.outcomes).report;
    console.log(JSON.stringify({ source, name: 'han35', total: ref.total, p99: ref.latencyUs.p99 }));
    const model = { identify(input) { return detect(input.text, input.page, input.local).lang; }, predict(input) {
            const x = detect(input.text, input.page, input.local);
            const skip = x.lang && ((x.lang === input.to && x.margin > 0.1) ||
                (x.lang !== input.to && input.sources.length && !input.sources.includes(x.lang) && x.margin > 0.3));
            return { ranges: skip ? [] : [[0, input.text.length]], nn: 0 };
        } };
    const report = evaluate(cases, model, b.outcomes).report;
    console.log(JSON.stringify({ source, name: 'candidate', total: report.total, languages: report.languages, p99: report.latencyUs.p99 }));
}
