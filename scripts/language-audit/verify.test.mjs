import assert from 'node:assert/strict';
import test from 'node:test';
import { audit } from './verify.mjs';
import result from '../language-v6/result-h.json' with {type: 'json'};
import freeze from '../language-v6/freeze-h.json' with {type: 'json'};

test('逐来源重算两个口径，不允许只保留更有利的结果或更换分母', () => {
    const status = audit(result, freeze);
    assert.deepEqual(status.failures, ['wiki']);
    assert.deepEqual(status.review, ['wiki', 'unknown']);
    const invalid = structuredClone(result);
    invalid.reports.wiki.scores[invalid.winner].target++;
    assert.throws(() => audit(invalid, freeze));
    assert.throws(() => audit({...result, release: true}, freeze));
    assert.throws(() => audit({...result, passages: {...result.passages, unknown: undefined}}, freeze));
});

test('配对增益、权重、固定回归与门槛必须和原始记录一致', () => {
    const changed = structuredClone(result);
    changed.reports.dom.scores[changed.winner].vsV2.regressed++;
    assert.throws(() => audit(changed, freeze));
    assert.throws(() => audit(result, {...freeze, regression: 319}));
    assert.throws(() => audit({...result, bytes: 0}, freeze));
    const altered = structuredClone(result);
    altered.reports.wiki.same = true;
    assert.throws(() => audit(altered, freeze));
});
