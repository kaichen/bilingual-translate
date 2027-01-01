// 固定同一批开发原文，重抽用户偏好。缓存只用于复用相同输入的计数，不在此测性能。
import { grade } from '../evaluate.mjs';
import { openCases, primary } from './banks.mjs';
import { create } from './pipeline.mjs';

export function sweep(model, name, firstSeed) {
    const cache = new Map(), totals = [];
    for (let i = 0; i < 8; i++) {
        const seed = firstSeed + 1000 * i;
        const total = {seed, missed: 0, translate: 0, redundant: 0, target: 0, outside: 0, excluded: 0};
        for (const row of openCases(name, seed)) {
            const key = JSON.stringify(row.input);
            if (!cache.has(key)) cache.set(key, grade(row, model.predict(row.input)));
            const result = cache.get(key);
            for (const field of ['missed', 'translate', 'redundant', 'target', 'outside', 'excluded']) {
                total[field] += result[field];
            }
        }
        totals.push(total);
    }
    return totals;
}

if (import.meta.main) {
    const model = create(undefined, process.argv[2]);
    for (const [i, name] of primary.slice(0, 4).entries()) {
        console.log(JSON.stringify({name, totals: sweep(model, name, 4701 + i)}));
    }
}
