// 开发集错误归因；只把 input 传给预测器，不保存或用于训练。
import { create } from './model.mjs';
import { development, grade } from '../evaluate.mjs';
const model = create({}, process.argv[2] ?? 'compact');
const counts = {};
for (const row of development()) {
    const prediction = model.predict(row.input), result = grade(row, prediction);
    if (result.correct) continue;
    const group = row.kind + ':' + (result.missed ? 'miss' : result.redundant ? 'redundant' : 'outside');
    counts[group] = (counts[group] ?? 0) + 1;
    if (counts[group] <= 3) console.log(JSON.stringify({group, input: row.input, expected: row.expected, ranges: prediction.ranges}));
}
console.error(JSON.stringify(counts));
