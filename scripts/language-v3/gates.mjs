import { primary } from '../language/v2/banks.mjs';

// 每个来源单独计数。没有目标语样本时同语率不适用。
export function gates(row, b0, bytes, p99Us) {
    const recall = row.translate > 0 && row.missed * 200 < row.translate;
    const same = row.target ? row.redundant * 100 < row.target : null;
    const scope = row.outside <= b0.outside && row.redundant <= b0.redundant;
    const budget = row.cases > 0 && row.routed * 10 <= row.cases && bytes <= 256 * 1024 && p99Us < 1000;
    return {recall, same, scope, budget, release: recall && same !== false && scope && budget};
}

export function rank(rows, base, bytes) {
    let qualified = true, release = true, worst = 0, accuracy = 0, missed = 0;
    for (const name of primary) {
        const t = rows[name], b = base[name];
        for (const k of ['cases', 'target', 'translate', 'excluded']) {
            if (t[k] !== b[k]) throw new Error('基线与候选分母不一致 ' + name + '/' + k);
        }
        const result = gates(t, b, bytes, t.p99Us);
        qualified &&= result.recall && result.scope && result.budget;
        release &&= result.release;
        worst = Math.max(worst, t.redundant / (t.target || 1));
        accuracy += t.correct / t.cases / primary.length;
        missed += t.missed;
    }
    return {qualified, release, worst, accuracy, missed, bytes};
}

export function select(candidates) {
    const entries = Object.entries(candidates).filter(([, v]) => v.qualified);
    if (!entries.length) throw new Error('没有满足漏译、范围和成本门槛的候选');
    entries.sort(([, a], [, b]) => Number(b.release) - Number(a.release) || a.worst - b.worst ||
        b.accuracy - a.accuracy || a.missed - b.missed || a.bytes - b.bytes);
    return entries[0][0];
}
