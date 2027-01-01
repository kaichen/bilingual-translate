// 仅加载公开开发分区；为每个来源单独报告与基线配对的结果。
import { suites } from '../banks.mjs';
import { baseline, development, evaluate, production } from '../../evaluate.mjs';
import { create } from './model.mjs';
const api = await production('utils/common.ts');
const args = process.argv.slice(2);
const models = Object.fromEntries(args.filter(name => name !== '--v1').map(name => [name, create(api, name)]));
const banks = await suites();
if (args.includes('--v1')) banks.v1 = development();
for (const [source, rows] of Object.entries(banks)) {
    const base = evaluate(rows, baseline(api));
    console.log(JSON.stringify({source, candidate: 'B0', ...base.report}));
    for (const [candidate, model] of Object.entries(models)) {
        console.log(JSON.stringify({source, candidate, ...evaluate(rows, model, base.outcomes).report}));
    }
}
