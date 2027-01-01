import assert from 'node:assert/strict';
import { primary } from '../language/v2/banks.mjs';
import { interfaces } from '../language-v4/banks.mjs';
import { measure } from '../language-v4/rank.mjs';

// 自动原文的轮换只含单段，任一漏译或多送均对应一个整例错误。
export function pressure(counts) {
    const {translate, target, missed, redundant} = counts;
    assert.ok(translate > 0 && target >= 0 && missed >= 0 && missed <= translate &&
        redundant >= 0 && redundant <= target);
    return {
        risk: Math.max(missed * 200 / translate, target ? redundant * 100 / target : 0),
        accuracy: 1 - (missed + redundant) / (translate + target),
    };
}

export function rank(rows, base, rotations, bytes, name) {
    const trial = measure(rows, base, bytes, name);
    const groups = [...new Set([...primary, ...interfaces])];
    const accuracy = groups.map(k => rows[k].correct / rows[k].cases);
    let worst = trial.worst;
    for (const key of ['ui', 'prose', 'wiki', 'unknown', 'articles', 'projects']) {
        const counts = rotations[key];
        assert.ok(counts, '缺少轮换组 ' + key);
        const t = pressure(counts);
        worst = Math.max(worst, t.risk);
        accuracy.push(t.accuracy);
    }
    return {...trial, worst, accuracy: accuracy.reduce((a, b) => a + b) / accuracy.length};
}

export function select(ranks) {
    const valid = Object.entries(ranks).filter(([, r]) => r.qualified);
    assert.ok(valid.length, '开放主组与固定回归无合格候选');
    valid.sort(([, a], [, b]) => a.failed - b.failed || a.worst - b.worst ||
        b.accuracy - a.accuracy || a.bytes - b.bytes);
    return valid[0][0];
}
