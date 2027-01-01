// 独立来源不提供真值语言提示。先冻结候选，最终评分才构造这些输入。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { ROOT, LANGUAGES, example, generate, readBank } from './generator.mjs';

const unseenSha = '31447f9f0b3d8a416d20d0bde7442b0d1e96fc6da70db511abe8872d77c05f64';

function readUnseen() {
    const data = readFileSync(resolve(ROOT, 'sealed/unseen.jsonl'));
    if (createHash('sha256').update(data).digest('hex') !== unseenSha) throw new Error('未知语种语料校验失败');
    return data.toString().trimEnd().split('\n').map(line => JSON.parse(line));
}

export function isolated(rows, name, seed) {
    return Array.from(generate(rows, 'mono', rows.length, seed), row => ({
        ...row, id: name + '-' + row.id, kind: name,
        input: { ...row.input, page: undefined, local: undefined },
    }));
}

// 只取同一文档内原始序号连续的异语片段。两侧动作相反，比较无提示和仅提供边界的结果。
export function neighbors(rows, marked) {
    const result = [];
    const index = new Map(rows.map(row => [row.id, row]));
    for (const left of rows) {
        const pos = Number(left.id.slice(left.id.lastIndexOf('/') + 1));
        const right = index.get(left.group + '/' + (pos + 1));
        if (!right || left.lang === right.lang) continue;
        const to = [left.lang, right.lang].find(lang => LANGUAGES.includes(lang));
        if (!to) continue;
        const kind = marked ? 'marked' : 'adjacent';
        const row = example(kind + '-' + left.id, kind, [left, right], { to, separator: ' ' });
        if (marked) row.input.hints.push({ start: left.text.length + 1, end: row.input.text.length });
        result.push(row);
    }
    return result;
}

export function holdout() {
    const rows = readBank('blind');
    const page = readBank('page');
    return {
        blind: [...generate(rows, 'mono', rows.length, 9301), ...generate(rows, 'mixed', rows.length, 9301),
            ...generate(rows, 'stress', rows.length, 9302)],
        ui: isolated(readBank('ui'), 'ui', 9303),
        page: isolated(page, 'page', 9304),
        unseen: isolated(readUnseen(), 'unseen', 9305),
        adjacent: neighbors(page, false),
        marked: neighbors(page, true),
    };
}
