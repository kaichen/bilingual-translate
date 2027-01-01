import assert from 'node:assert/strict';
import test from 'node:test';
import { hash, primary } from '../language/v2/banks.mjs';
import { interfaces } from './banks.mjs';
import { confirm } from './experiment.mjs';
import { measure, select } from './rank.mjs';

const good = {translate: 2000, target: 1000, excluded: 100, cases: 3100, missed: 9, redundant: 9,
    outside: 0, correct: 3082, p99Us: 90, routed: 300};
const control = Object.fromEntries([...primary, ...interfaces, 'legacy'].map(name =>
    [name, {...good, redundant: 100, regression: 320}]));
function result(changes) {
    const rows = Object.fromEntries(Object.keys(control).map(k => [k, {...good, regression: 320, ...changes[k]}]));
    return measure(rows, control, 230000);
}

test('主组严格准入，补充界面先比失败组数，再比最差超限程度', () => {
    const two = result({dark: {missed: 10}, editor: {redundant: 10}});
    const one = result({dark: {missed: 20, redundant: 11}});
    const lower = result({dark: {redundant: 13}});
    assert.equal(select({two, one}), 'one');
    assert.equal(select({one, lower}), 'lower');
    const old = result({legacy: {regression: 319}});
    const primary = result({dom: {missed: 10}});
    assert.throws(() => select({old, primary}), /没有合格候选/);
    assert.throws(() => result({cut: {target: 200}}), /分母/);
    assert.throws(() => result({wiki: {p99Us: 1000}}), /耗时超限 .*wiki/);
    assert.throws(() => result({prose: {p99Us: undefined}}), /耗时超限 .*prose/);
    assert.equal(result({wiki: {p99Us: 999}}).qualified, true);
});

test('D 达标时 E 只能确认相同记录，未通过时拒绝原样再测', () => {
    const d = {wave: 'd', winner: 'sample', weights: {sample: {bytes: 1024}}};
    const e = {...d, wave: 'e'};
    const prior = {release: true, freeze: hash(JSON.stringify(d, null, 2) + '\n')};
    assert.doesNotThrow(() => confirm(prior, e));
    assert.throws(() => confirm(prior, {...e, weights: {}}), /原样确认/);
    assert.throws(() => confirm({...prior, release: false}, e), /改进/);
});
