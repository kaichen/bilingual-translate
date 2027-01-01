import assert from 'node:assert/strict';
import test from 'node:test';
import { choose, paired } from './experiment.mjs';

test('按三类错误、权重、延迟和调用预算筛选，平分优先避免漏译', () => {
    const b0 = { cases: 100, missed: 4, redundant: 5, outside: 3 };
    const base = { correct: 95, missed: 2, redundant: 2, outside: 1, fast: true, bytes: 100, routed: 0 };
    const scores = {
        outside: { ...base, correct: 96, outside: 4 },
        slow: { ...base, correct: 97, fast: false },
        large: { ...base, correct: 98, bytes: 262145 },
        linear: base,
        full: { ...base, correct: 97, missed: 1, redundant: 1, routed: 11 },
        cheap: { ...base, missed: 1, redundant: 3, routed: 10 },
    };
    assert.equal(choose(scores, b0), 'full');
    assert.equal(choose(scores, b0, 0.1), 'cheap');
    assert.throws(() => choose({large: scores.large}, b0), /无合格候选/);
    assert.deepEqual(paired([1, 0, 1, 0], [0, 1, 1, 1]), {fixed: 2, regressed: 1});
});
