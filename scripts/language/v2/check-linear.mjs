// 共享同一批输入，逐项核对 Python 与 JS 的归一化、量化权重和预测。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { linearClassifier } from './linear.mjs';
import { evaluate } from '../evaluate.mjs';
import { suites } from './banks.mjs';
import { shouldSend } from '../search/common.mjs';

const texts = ['A', '𠮷野家の旅', 'München 🙂', 'François, comment ça va ?', 'Вітаю, світе!', '서울역', '📚 测试脚本'];
for (const version of ['v1', 'v2']) {
    const data = readFileSync('.agents/out/language-' + version + '/open/train.jsonl', 'utf8');
    texts.push(...data.trimEnd().split('\n').filter((_, i) => i % 120 === 0).map(line => JSON.parse(line).text));
}
const python = spawnSync('agent-python', ['-B', '-c', String.raw`
import sys, json
sys.path.insert(0, 'scripts/language/v2')
from train import V2, features, LANGS, np
samples = [features(t) for t in json.load(sys.stdin)]
predictions = {}
for name in ('control', 'domain'):
    data = (V2 / (name + '.bin')).read_bytes()
    size = 16384 * len(LANGS)
    table = np.frombuffer(data, 'i1', count=size).reshape(16384, len(LANGS))
    scale, bias = np.split(np.frombuffer(data, '<f4', offset=size), 2)
    predictions[name] = [LANGS[(table[ids].sum(axis=0) * scale / np.sqrt(len(ids)) + bias).argmax()] for ids in samples]
print(json.dumps(predictions))
`], { encoding: 'utf8', input: JSON.stringify(texts) });
assert.equal(python.status, 0, python.stderr);
const {flat, ...banks} = await suites();
for (const [name, expected] of Object.entries(JSON.parse(python.stdout))) {
    const classify = linearClassifier(name);
    assert.deepEqual(texts.map(text => classify(text).lang), expected);
    console.log(name, '跨运行时预测一致', expected.length);
    // 消融时只用明确的 DOM 边界和分类器，不加文字体系或拒判规则。
    const model = {
        predict({text, slots, ...policy}) {
            const spans = slots?.length ? slots : [{start: 0, end: text.length}];
            const ranges = spans.filter(({start, end}) => shouldSend(classify(text.slice(start, end)).lang, policy))
                .map(({start, end}) => [start, end]);
            return {ranges, nn: 0};
        },
    };
    for (const [bank, rows] of Object.entries(banks)) {
        const {correct, missed, redundant, outside} = evaluate(rows, model).report.total;
        console.log(bank, {correct, missed, redundant, outside});
    }
}
