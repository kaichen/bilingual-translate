import { rank } from '../language-v3/gates.mjs';
import { interfaces } from './banks.mjs';

// 主组和固定回归是必要条件。通过后再按预注册顺序比较六个独立界面来源。
export function measure(rows, base, bytes) {
    const {release} = rank(rows, base, bytes);
    const qualified = release && rows.legacy.regression === 320;
    let failed = 0, worst = 0, accuracy = 0;
    for (const name of interfaces) {
        const t = rows[name], b = base[name];
        if (!t.translate || !t.target || t.translate !== b.translate || t.target !== b.target ||
            t.cases !== b.cases || t.excluded !== b.excluded) throw new Error('分母不符 ' + name);
        const factor = Math.max(t.missed * 200 / t.translate, t.redundant * 100 / t.target);
        failed += Number(factor >= 1);
        worst = Math.max(worst, factor);
        accuracy += t.correct / t.cases / interfaces.length;
    }
    return {qualified, failed, worst, accuracy, bytes};
}

export function select(ranks) {
    const entries = Object.entries(ranks).filter(([, r]) => r.qualified);
    if (!entries.length) throw new Error('没有合格候选');
    entries.sort(([, a], [, b]) => a.failed - b.failed || a.worst - b.worst ||
        b.accuracy - a.accuracy || a.bytes - b.bytes);
    return entries[0][0];
}
