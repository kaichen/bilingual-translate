import test from 'node:test';
import assert from 'node:assert/strict';
import { create, hashes, SIZE } from './cyr-lexical.mjs';
test('两组同向词频证据才改变俄乌分差，保留真实前向计数', () => {
    const weights = new Int8Array(SIZE), [a, b] = hashes('тест');
    weights[a] = 32;
    weights[b] = 32;
    const adjust = create(weights), before = { lang: 'uk', signed: -1, margin: 1, nn: 0 };
    assert.deepEqual(adjust('ТЕСТ', before), { lang: 'ru', signed: 1, margin: 1, nn: 0 });
    weights[b] = -32;
    assert.equal(adjust('тест', before), before);
});
test('其他语言、不完整结果和非法权重不会被误处理', () => {
    const adjust = create(new Int8Array(SIZE)), han = { lang: 'zh-Hans', signed: 2, margin: 2, nn: 0 };
    assert.equal(adjust('中文', han), han);
    const unknown = { lang: undefined, margin: 0, nn: 0 };
    assert.equal(adjust('текст', unknown), unknown);
    assert.throws(() => create(new Int8Array(3)), /权重长度/);
});


test('分解的西里尔重音先规范化再分词',()=>{
    const weights=new Int8Array(SIZE),[a,b]=hashes('йод');weights[a]=32;weights[b]=32;
    const adjust=create(weights),before={lang:'uk',signed:-1,margin:1,nn:0};
    assert.deepEqual(adjust('и\u0306од',before),adjust('йод',before));
});
