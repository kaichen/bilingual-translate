// 固定为首选语种决策，只改变词频强度。补充来源只列诊断，不参与权重排序。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluate } from '../language/evaluate.mjs';
import { openCases } from '../language/v2/banks.mjs';
import { classifier } from './latin.mjs';
import { lexicon, scoreLatin } from './lexicon.mjs';
import { editor, office, ROOT } from './validation.mjs';

const linear = classifier(readFileSync(resolve(ROOT, 'latin.bin')));
const lookup = lexicon(readFileSync(resolve(ROOT, 'lexicon.bin')));
const banks = {ui: openCases('ui', 4701), prose: openCases('prose', 4702), editor: editor(), office: office()};
for (const [name, rows] of Object.entries(banks)) {
    const cases = rows.filter(({input: {text}}) => !/[^\p{Script=Latin}\P{L}]/u.test(text));
    let reference;
    for (const weight of [0, .6, 1, 1.4]) {
        const model = {
            predict({text, to, sources}) {
                const {lang} = scoreLatin(text, linear, weight ? lookup : undefined, weight);
                const send = lang !== to && (!sources.length || sources.includes(lang));
                return {ranges: send ? [[0, text.length]] : [], nn: 0};
            },
        };
        const {report: {total}, outcomes} = evaluate(cases, model, reference);
        reference ??= outcomes;
        console.log(JSON.stringify({name, weight, total}));
    }
}
