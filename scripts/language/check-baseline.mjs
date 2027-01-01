import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import frozen from './baseline.json' with { type: 'json' };
import { baseline, development, evaluate, production } from './evaluate.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');

export async function checkBaseline() {
    for (const [file, expected] of Object.entries(frozen.checks)) {
        const path = resolve(import.meta.dirname, '../..', file);
        assert.equal(hash(readFileSync(path)), expected, '基线文件已变化 ' + file);
    }
    const rows = development(frozen.seed);
    assert.equal(hash(JSON.stringify(rows)), frozen.inputs, '开发集顺序或内容不符');
    const api = await production('utils/common.ts');
    const { report, outcomes } = evaluate(rows, baseline(api));
    assert.equal(hash(outcomes), frozen.outcomes, '逐例正确性变化');
    assert.deepEqual(report.total, frozen.total);
    assert.deepEqual(report.suites, frozen.suites);
    return report;
}

if (import.meta.main) {
    const { total, latencyUs } = await checkBaseline();
    console.log({ total, latencyUs });
}
