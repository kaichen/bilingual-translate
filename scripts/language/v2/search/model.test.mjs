import test from 'node:test';
import assert from 'node:assert/strict';
import { actionScores, decide, makeModel, partitions, shortPolicy } from './model.mjs';
import { LANGS } from '../../search/code.mjs';

const scores = entries => Float64Array.from(LANGS, lang => entries[lang] ?? -10);

test('低把握时送译，充分证据才跳过目标语或列表外语种', () => {
    const policy = {to: 'en', sources: ['fr']};
    assert.equal(decide(scores({en: 2, fr: 1.5}), policy, 1), true);
    assert.equal(decide(scores({en: 4, fr: 1}), policy, 1), false);
    assert.equal(decide(scores({de: 4, fr: 1}), policy, 1), false);
    assert.equal(decide(scores({de: 2, fr: 1.5}), policy, 1), true);
    assert.equal(decide(scores({en: 10}), {to: 'zh-Hant', sources: []}, 1), true);
    assert.equal(decide(scores({en: 10, fr: 0}), {to: 'zh-Hant', sources: ['fr']}, 1), false);
    assert.equal(actionScores(scores({en: 4, fr: 1}), policy).skip, 4);
});

test('可靠槽位完整保留，不按内部句界或格式切分', () => {
    const text = 'First sentence. Next sentence.中文。';
    const index = text.indexOf('中文');
    assert.deepEqual(partitions(text, [], [{start: 0, end: index}, {start: index, end: text.length}]), [0, index, text.length]);
    assert.throws(() => partitions('🧭text', [], [{start: 1, end: 3}]), /语义区间/);
    assert.throws(() => partitions('abcdef', [], [{start: 0, end: 4}, {start: 3, end: 6}]), /语义区间/);
});

test('未知文字送译，日语长音符不触发未知文字回退', () => {
    const linear = () => ({lang: 'en', scores: scores({en: 8, fr: 0}), nn: 0});
    const model = makeModel(linear);
    const input = {to: 'en', sources: [], hints: []};
    assert.deepEqual(model.predict({...input, text: 'مرحبا'}).ranges, [[0, 5]]);
    assert.deepEqual(model.predict({...input, text: 'مرحبا', sources: ['fr']}).ranges, []);
    assert.deepEqual(model.predict({...input, text: 'مرحبا', sources: ['ar']}).ranges, [[0, 5]]);
    assert.deepEqual(model.predict({...input, text: 'Hi مرحبا', sources: ['fr']}).ranges, [[0, 8]]);
    assert.deepEqual(model.predict({...input, text: 'テストー', to: 'ja'}).ranges, []);
});

test('只在决策不清时调用网络，并对实际前向计数', () => {
    let calls = 0;
    const model = makeModel(() => ({lang:'en', scores:scores({en: 2, fr:1}), nn:0}),
        () => { calls++; return {lang:'fr', scores:scores({en:0, fr:5}), nn:1}; }, {route:2, gap:0});
    assert.deepEqual(model.predict({text:'Hello', to:'en', sources:[], hints:[]}), {ranges:[[0,5]], nn:1});
    assert.equal(calls, 1);
    const stable = makeModel(() => ({lang:'en', scores:scores({en: 5, fr:0}), nn:0}),
        () => { throw new Error('不应调用'); }, {route:2, gap:0});
    assert.deepEqual(stable.predict({text:'Hello', to:'en', sources:[], hints:[]}), {ranges:[], nn:0});
});

test('两个 DOM 槽位独立决策并保留 UTF-16 坐标', () => {
    const linear = text => /\p{Script=Han}/u.test(text)
        ? {lang:'zh-Hans', scores:scores({'zh-Hans':8, en:0}), nn:0}
        : {lang:'en', scores:scores({en:8, 'zh-Hans':0}), nn:0};
    const model = makeModel(linear, undefined, {coherent:true});
    const text = '🧭你好朋友。Good morning.';
    const start = text.indexOf('Good');
    const slots = [{start:0,end:start}, {start,end:text.length}];
    assert.deepEqual(model.predict({text, to:'zh-Hans', sources:[], hints:[], slots}),
        {ranges:[[start,text.length]], nn:0});
});

test('未知来源和低把握的目标语不能被排除', () => {
    const linear = () => ({lang:'fr', scores:scores({fr:6, en:1}), nn:0});
    const model = makeModel(linear);
    assert.deepEqual(model.predict({text:'Bonjour', to:'en', sources:['ar'], hints:[]}).ranges, [[0,7]]);
    const cyrillic = makeModel(linear, undefined, {alpha:true});
    assert.deepEqual(cyrillic.predict({text:'Қазақ тілі', to:'en', sources:['ru'], hints:[]}).ranges, []);
    assert.deepEqual(cyrillic.predict({text:'Қазақ тілі', to:'en', sources:[], hints:[]}).ranges, [[0,10]]);
});


test('短句阈值随信息量增加而降低，长段落使用独立阈值', () => {
    const o = {gap: 0.5, sourceGap: 0.25, shortGap: 5, shortSourceGap: 2.5, adaptive: true};
    assert.deepEqual(shortPolicy(5, o), {targetGap:5, sourceGap:2.5});
    assert.deepEqual(shortPolicy(20, o), {targetGap:2.5, sourceGap:1.25});
    assert.deepEqual(shortPolicy(60, o), {targetGap:0.5, sourceGap:0.25});
});

test('汉字主体可以调整中文目标的阈值，不能将含假名的日语当中文', () => {
    const linear = () => ({lang:'zh-Hans', scores:scores({'zh-Hans':4, ja:1}), nn:0});
    const base = makeModel(linear, undefined, {shortGap:5});
    const adjusted = makeModel(linear, undefined, {shortGap:5, hanGap:2});
    const input = {to:'zh-Hans', sources:[], hints:[]};
    assert.deepEqual(base.predict({...input, text:'界面文字'}).ranges, [[0,4]]);
    assert.deepEqual(adjusted.predict({...input, text:'界面文字'}).ranges, []);
    assert.deepEqual(adjusted.predict({...input, text:'文字です'}).ranges, [[0,4]]);
});
