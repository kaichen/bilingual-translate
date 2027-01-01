// 仅从开放 UI/散文开发集取单段，比较固定随机设置；不向检测器传入标签。
import { readFileSync } from 'node:fs';
import { isolated } from '../../language/holdout.mjs';
import { baseline, evaluate, production } from '../../language/evaluate.mjs';
import { linearClassifier } from '../../language/v2/linear.mjs';
import { create } from './model.mjs';
const api = await production('utils/common.ts'), linear = linearClassifier('domain');
const candidates = Object.fromEntries(process.argv.slice(2).map(name => {
    const decide = create(linear, name);
    return [name, {predict(input) {return {ranges:decide(input) ? [[0,input.text.length]] : [], nn:0};}}];
}));
const seed = Number(process.env.V3_SEED ?? 4701);
for (const [source, offset] of [['ui',0],['prose',1]]) {
    const rows = readFileSync(`.agents/out/language-v2/open/${source}.jsonl`, 'utf8').trim().split('\n').map(JSON.parse);
    const samples = isolated(rows, source, seed + offset).filter(row => (row.input.text.match(/\p{L}/gu) ?? []).length < 60);
    const base = evaluate(samples, baseline(api));
    console.log(JSON.stringify({source,name:'B0',total:base.report.total,p99:base.report.latencyUs.p99}));
    for (const [name, model] of Object.entries(candidates)) {
        const result = evaluate(samples, model, base.outcomes).report;
        console.log(JSON.stringify({source,name,total:result.total,languages:result.languages,p99:result.latencyUs.p99}));
    }
}
