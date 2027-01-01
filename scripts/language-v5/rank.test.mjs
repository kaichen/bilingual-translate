import assert from 'node:assert/strict';
import test from 'node:test';
import { example } from '../language/generator.mjs';
import { sweep } from '../language-v3/pressure.mjs';
import { blind } from './banks.mjs';
import { pressure, select } from './rank.mjs';

test('只按开放单段轮换六个目标语，未知项目没有同语分母', async () => {
    const sample = lang => example('word', 'test', [{text: 'Hello', lang}], {to: 'en', sources: ['fr']});
    const model = {predict({text, to, sources, page, local}) {
        assert.deepEqual(sources, []);
        assert.equal(page ?? local, undefined);
        return {ranges: to === 'en' ? [] : [[0, text.length]], nn: 0};
    }};
    const known = sweep([sample('en')], model);
    const unknown = sweep([sample('abc')], model);
    assert.deepEqual(pressure(known), {risk: 0, accuracy: 1});
    assert.equal(unknown.target, 0);
    assert.deepEqual(pressure(unknown), {risk: 200 / 6, accuracy: 1 - 1 / 6});
    assert.throws(() => pressure({...unknown, redundant: 1}));
    await assert.rejects(blind('open'));
});

test('先守主组和开放界面门槛，再选最坏风险较小的候选', () => {
    const a = {qualified: true, failed: 0, worst: 1.2, accuracy: .99, bytes: 200};
    const choices = {
        invalid: {...a, qualified: false, worst: 0},
        failed: {...a, failed: 1, worst: 1.05},
        average: {...a, accuracy: .999, bytes: 100},
        stable: {...a, worst: 1.1},
        compact: {...a, worst: 1.1, bytes: 180},
    };
    assert.equal(select(choices), 'compact');
    assert.throws(() => select({one: choices.invalid}));
});
