import { baseline, evaluate, production } from '../evaluate.mjs';
import { openCases } from './banks.mjs';
import { linearClassifier } from './linear.mjs';
import { recognize, sendParagraph } from './paragraph.mjs';
import { vocabulary } from './vocabulary.mjs';

const api = await production('utils/common.ts');
const infer = linearClassifier(), profile = vocabulary();
for (const [source, seed] of [['prose', 4702], ['wiki', 4703], ['unknown', 4704]]) {
    const records = new Map();
    for (let offset = 0; offset <= 7000; offset += 1000) {
        const rows = openCases(source, seed + offset).filter(({input}) => (input.text.match(/\p{L}/gu) ?? []).length >= 60);
        if (!offset) {
            for (const {input: {text}} of rows) {
                const scores = infer(text);
                records.set(text, [false, true].map(check => recognize(text, scores, profile, check)));
            }
        }
        const report = {source, seed: seed + offset};
        for (const [index, name] of ['coverage', 'citations'].entries()) {
            const model = {predict(input) {
                const send = sendParagraph(records.get(input.text)[index], input);
                return {ranges: send ? [[0, input.text.length]] : [], nn: 0};
            }};
            report[name] = evaluate(rows, model).report.total;
        }
        if (!offset) report.B0 = evaluate(rows, baseline(api)).report.total;
        console.log(JSON.stringify(report));
    }
}
