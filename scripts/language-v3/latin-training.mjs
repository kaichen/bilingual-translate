// 只允许四个训练分区。校验摘要后按行读取，不构造或访问开发与盲测输入。
import assert from 'node:assert/strict';
import { createReadStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { hash } from '../language/v2/banks.mjs';
import { ROOT } from './validation.mjs';
import { latin, words } from './latin.mjs';

const training = {
    '../language-v1/open/train': 'e72e8c75bf52a6721a8d5325d8ea0c1e0b33096d0ec0985181ee4ec44f89ef5e',
    '../language-v2/open/train': '32801394cc7e577e712dd4375cdedb49a254396fadc11a0f16a121fa8309affa',
    'open/kde': 'e8ce1dfde0b8ef7b330844e7bd814baed0e83fc8adac9cd306eaf6fd0ff1ff02',
    'open/media': 'ccfe611054c8d7b3fbf876d8597dc2f741fc42e81c8f11cca73615c8c21a15aa',
};

export const priorities = {media: .15, technical: .28};

export function priorityArg() {
    const arg = process.argv.find(s => s.startsWith('--priority='));
    if (!arg) return;
    const name = arg.slice('--priority='.length);
    assert.ok(Object.hasOwn(priorities, name), '未知的领域词权重');
    return name;
}

export async function* documents(interfaceOnly = false) {
    for (const [file, digest] of Object.entries(training)) {
        if (interfaceOnly && file.includes('v1/')) continue;
        const path = resolve(ROOT, file + '.jsonl');
        assert.equal(hash(readFileSync(path)), digest);
        for await (const line of createInterface({input: createReadStream(path)})) {
            const {lang, text} = JSON.parse(line);
            yield {lang, text, file};
        }
    }
}

export async function* samples(limit = Infinity) {
    for await (const {lang, text, file} of documents()) {
        const k = latin.indexOf(lang);
        if (k < 0 || text.length > limit || /[^\p{Script=Latin}\P{L}]/u.test(text)) continue;
        const tokens = words(text);
        if (tokens.length) yield {k, tokens, file};
    }
}
