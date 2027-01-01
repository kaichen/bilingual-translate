import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { grade } from '../language/evaluate.mjs';
import { regression } from '../language/generator.mjs';
import { MAX_TOTAL_BYTES } from './contract.mjs';
import { createPipeline, resolveWeightPath } from './pipeline.mjs';

const weightPath = resolveWeightPath();
const pipe = createPipeline({ weights: weightPath });

test('权重包体积严格 <= 256 KiB 且成功挂载 9 张位图', () => {
    const size = statSync(weightPath).size;
    assert.ok(size <= MAX_TOTAL_BYTES, `v8.bin 超出 256 KiB: ${size}`);
    assert.equal(pipe.weightBytes, size);
    for (const lang of ['en', 'fr', 'ru']) {
        assert.ok(pipe.model.bitsets[lang]?.word, `${lang} 缺少 word 位图`);
        assert.ok(pipe.model.bitsets[lang]?.trigram, `${lang} 缺少 trigram 位图`);
        assert.ok(pipe.model.bitsets[lang]?.frequent, `${lang} 缺少 frequent 位图`);
    }
});

test('v1 320 固定回归用例 100% 通过 (grade 兼容)', () => {
    const rows = Array.from(regression());
    assert.equal(rows.length, 320);
    let missed = 0, redundant = 0, outside = 0;
    for (const row of rows) {
        const pred = pipe.predict(row.input);
        const sc = grade(row, pred);
        missed += sc.missed;
        redundant += sc.redundant;
        outside += sc.outside;
    }
    assert.equal(missed, 0, '320 回归存在漏译');
    assert.equal(redundant, 0, '320 回归存在同语多送');
    assert.equal(outside, 0, '320 回归存在范围外送译');
});

test('端到端 identify() 与代表性根因用例验证', () => {
    // 1. 韩语 1-2 谚文短词不再误判为中文
    assert.equal(pipe.identify({ text: '설정' }), 'ko');
    assert.equal(pipe.identify({ text: '저장' }), 'ko');
    // 2. 中文夹杂 4+ 拉丁专名主句保护
    assert.equal(pipe.identify({ text: '有一个叫做 Mercat de la Concepcie 的市场。' }), 'zh-Hans');
    // 3. 德语强词 Max-Evidence（英文许可证前缀后接德语）
    assert.equal(pipe.identify({ text: 'GNU Lesser General Public License, Version 2.1 oder neuer' }), 'de');
    // 4. 俄语 / 乌克兰语区分
    assert.equal(
        pipe.identify({ text: 'Этот пример показывает работу быстрого определения языка на длинных русских текстах и предложениях.' }),
        'ru',
    );
    assert.equal(
        pipe.identify({ text: 'Цей приклад показує роботу швидкого визначення мови на українських текстах та реченнях.' }),
        'uk',
    );
    // 5. 未知语言瞬判拦截（波兰语/泰语）
    assert.equal(pipe.identify({ text: 'Wszystkie znaki towarowe należą do ich właścicieli.' }), undefined);
    assert.equal(pipe.identify({ text: 'ภาษาไทยเป็นภาษาราชการของประเทศไทย' }), undefined);
    // 指定已知源语列表时，未知语言不送译
    const polExcl = pipe.predict({
        text: 'Wszystkie znaki towarowe należą do ich właścicieli.',
        to: 'zh-Hans',
        sources: ['en', 'fr'],
        hints: [],
    });
    assert.deepEqual(polExcl.ranges, []);
});

test('显式 DOM slots 切分与按槽独立送译', () => {
    const text = 'Hello world today. 这是一段中文内容。';
    const res = pipe.predict({
        text,
        to: 'zh-Hans',
        sources: [],
        hints: [],
        slots: [
            { start: 0, end: 18 },
            { start: 19, end: text.length },
        ],
    });
    assert.equal(res.nn, 0);
    assert.deepEqual(res.ranges, [[0, 18]]);
});
