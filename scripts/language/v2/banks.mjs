import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { example, LANGUAGES } from '../generator.mjs';
import { isolated } from '../holdout.mjs';
import { projection } from './dom.mjs';
import { elementTarget, withDom } from './dom-fixture.mjs';
import splits from './splits.json' with { type: 'json' };

export const ROOT = resolve(import.meta.dirname, '../../../.agents/out/language-v2');
export const hash = data => createHash('sha256').update(data).digest('hex');
export const primary = ['ui', 'prose', 'wiki', 'unknown', 'dom'];

function load(part, name) {
    const spec = splits[part][name];
    const path = resolve(ROOT, part === 'open' ? 'open' : 'sealed/' + part, name + '.jsonl');
    const data = readFileSync(path);
    assert.equal(hash(data), spec.sha256, '分区不符 ' + name);
    const rows = data.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, spec.size);
    return rows;
}

// 仅在开放数据上改变用户偏好。盲测始终使用各批次预先固定的种子。
export function openCases(name, seed) {
    return isolated(load('open', name), name, seed);
}

// 用真实 DOM 节点和生产提取器构造输入。页面不含语言标签，分段位置只从提取结果取得。
function capture(api, left, right, useBreak) {
    const p = document.createElement('p');
    const block = () => document.createElement(useBreak ? 'span' : 'bdi');
    const a = block(), b = block(), link = document.createElement('a');
    const index = left.indexOf(' ') + 1;
    link.textContent = left.slice(0, index);
    a.append(link, left.slice(index));
    const code = document.createElement('code');
    code.textContent = 'protected';
    const strong = document.createElement('strong');
    strong.textContent = right;
    b.append(strong);
    p.append(a, code, useBreak ? document.createElement('br') : ' ', b);
    // 这些夹具均无 CSS。带样式、隐藏状态和回填另由 dom.test.mjs 的完整检查覆盖。
    return projection(api.captureSegment(elementTarget(p), false)).input;
}

export function mixedDom(api, banks, seed, count = 4000) {
    let state = seed;
    const pick = list => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return list[Math.floor(state / 4294967296 * list.length)];
    };
    const all = Object.values(banks).filter(bank => bank.length);
    const supported = all.flat().filter(r => LANGUAGES.includes(r.lang));
    if (!supported.length) throw new Error('缺少目标语片段');
    const dom = [], flat = [];
    for (let i = 0; i < count; i++) {
        const same = pick(supported);
        let other;
        for (let j = 0; j < 100; j++) {
            const candidate = pick(pick(all));
            if (same.lang !== candidate.lang && same.group !== candidate.group) {
                other = candidate;
                break;
            }
        }
        if (!other) throw new Error('没有独立的另一语种');
        const pair = pick([true, false]) ? [same, other] : [other, same];
        const useBreak = i % 2 === 0;
        const row = example('dom-' + seed + '-' + i, 'dom', pair, {to: same.lang, separator: useBreak ? '' : ' '});
        const observed = capture(api, pair[0].text, pair[1].text, useBreak);
        assert.equal(observed.text, row.input.text);
        assert.equal(observed.hints.length, 0);
        assert.deepEqual(observed.slots.map(s => [s.start, s.end]), row.expected.map(s => [s.start, s.end]));
        flat.push({...row, id: 'flat-' + row.id, kind: 'flat'});
        dom.push({...row, input: {...row.input, ...observed}});
    }
    return {dom, flat};
}

export async function suites(part = 'open') {
    const stage = ['open', 'a', 'b', 'c'].indexOf(part);
    if (stage < 0) throw new Error('未知分区');
    const seed = 4701 + stage * 100;
    const natural = {}, banks = {};
    for (const [i, name] of primary.slice(0, 4).entries()) {
        banks[name] = load(part, name);
        natural[name] = isolated(banks[name], name, seed + i);
    }
    const mixed = await withDom(api => mixedDom(api, banks, seed + 4));
    return {...natural, ...mixed};
}
