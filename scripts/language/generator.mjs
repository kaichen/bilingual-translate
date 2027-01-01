// 只用原句语言和用户配置生成期望。运行时检测器不能参与标注。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import splits from './splits.json' with { type: 'json' };
import phrases from './phrases.json' with { type: 'json' };

export const ROOT = resolve(import.meta.dirname, '../../.agents/out/language-v1');
export const LANGUAGES = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru'];
export const SEED = 701;

export function readBank(bank, root = ROOT) {
    if (!Object.hasOwn(splits, bank)) throw new Error('未知分区 ' + bank);
    const dir = ['train', 'dev'].includes(bank) ? 'open' : 'sealed';
    const bytes = readFileSync(resolve(root, dir, bank + '.jsonl'));
    if (createHash('sha256').update(bytes).digest('hex') !== splits[bank].sha256) {
        throw new Error('语料校验失败 ' + bank);
    }
    return bytes.toString().trimEnd().split('\n').map(line => JSON.parse(line));
}

// 固定 32 位状态，各套件独立用种子重放。
function random(seed) {
    return () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
}

export function example(id, kind, pieces, { to, sources = [], page, local, separator = '' }) {
    const input = { text: '', to, sources, page, local, hints: [] };
    const expected = [];
    for (const { text, lang, hint } of pieces) {
        if (input.text) input.text += separator;
        const start = input.text.length;
        input.text += text;
        const end = input.text.length;
        if (hint) input.hints.push({ start, end, lang: hint });
        const action = lang === to ? 'target' :
            sources.length && !sources.includes(lang) ? 'excluded' : 'translate';
        expected.push({ start, end, lang, action });
    }
    return { id, kind, origins: pieces.map(p => p.id), input, expected };
}

export function* generate(rows, kind, count = rows.length, seed = SEED) {
    if (!['mono', 'mixed', 'stress'].includes(kind) || !rows.length ||
        !Number.isSafeInteger(count) || count < 1 || !Number.isInteger(seed)) throw new Error('无效生成参数');
    const next = random(seed);
    const pick = list => list[Math.floor(next() * list.length)];
    const labels = [...new Set(rows.map(r => r.lang))];
    const order = rows.slice();
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    for (let i = 0; i < count; i++) {
        const first = order[i % order.length];
        const pieces = [first];
        if (kind === 'mixed') {
            let other;
            for (let j = 0; j < 100; j++) {
                const row = pick(rows);
                if (row.lang !== first.lang && row.group !== first.group) {
                    other = row;
                    break;
                }
            }
            if (!other) throw new Error('缺少独立的异语种原句');
            const mark = next();
            pieces.push({ ...other, hint: mark < 0.25 ? other.lang : mark < 0.3 ? pick(labels) : undefined });
            if (next() < 0.5) pieces.reverse();
        } else if (kind === 'stress') {
            // 插入术语时保留整句语义；不把每个英文品牌拆成另一条应译句。
            const prefix = pick(['🧭 ', 'HTTP 404 · ', 'React Server Components — ', 'v2.3.1 / ', 'API 🚀 ', '']);
            pieces[0] = { ...first, text: prefix + first.text + pick(['!', '…', ' ✅', '']) };
        }
        const represented = pieces.map(p => p.lang).filter(l => LANGUAGES.includes(l));
        const to = represented.length && next() < 0.35 ? pick(represented) : pick(LANGUAGES);
        const sources = [];
        if (next() < 0.35) {
            const candidates = LANGUAGES.filter(l => l !== to);
            const included = represented.filter(l => l !== to);
            sources.push(pick(included.length && next() < 0.5 ? included : candidates));
            if (next() < 0.3) sources.push(pick(candidates.filter(l => !sources.includes(l))));
        }
        const page = pick([first.lang, first.lang, undefined, pick(labels), pick(labels)]);
        const local = pick([undefined, undefined, undefined, undefined, first.lang, pick(labels)]);
        const separator = pick([' ', '\n', ' — ', ' / ', '']);
        yield example(kind + '-' + seed + '-' + i, kind, pieces, { to, sources, page, local, separator });
    }
}

// 保留原有 124 组最小对。分段版本单独记录中文和外语目标，便于定位多送与漏译。
export function* regression() {
    for (const [index, lang] of ['en', 'fr'].entries()) {
        const texts = phrases.map(pair => pair[index]);
        for (const [a, x] of texts.entries()) for (const [b, y] of texts.entries()) for (const [c, z] of texts.entries()) {
            if (new Set([a, b, c]).size !== 3 || !z.endsWith('.')) continue;
            const text = [x, y, z].join(' ');
            if (text.length !== 60) continue;
            for (const to of ['en', 'fr']) {
                const id = [lang, a, b, c, to].join('-');
                for (const n of [59, 60]) {
                    yield example(id + '-' + n, 'boundary', [{ id, lang, text: text.slice(0, n) }], { to, page: to });
                }
            }
        }
        for (const [i, text] of texts.entries()) {
            for (const [j, prefix] of ['提示。', '收到如下消息。', '以下为系统发出的原始提示，请根据提示继续操作。'].entries()) {
                const id = [lang, i, j].join('-');
                const zh = { id: 'prefix-' + j, lang: 'zh-Hans', text: prefix };
                const foreign = { id: lang + '-' + i, lang, text };
                const context = { to: zh.lang, page: zh.lang, local: zh.lang };
                yield example(id + '-inline', 'inline', [zh, { ...foreign, hint: lang }], context);
                yield example(id + '-prefix', 'split', [zh], context);
                yield example(id + '-foreign', 'split', [foreign], { ...context, local: lang });
            }
        }
    }
}

if (import.meta.main) {
    const [, , bank = 'dev', kind = 'mixed', n, seed = SEED] = process.argv;
    if (!['dev', 'train'].includes(bank)) throw new Error('仅开放训练与开发分区');
    const rows = readBank(bank);
    for (const sample of generate(rows, kind, n === undefined ? rows.length : Number(n), Number(seed))) {
        if (!process.stdout.write(JSON.stringify(sample) + '\n')) await once(process.stdout, 'drain');
    }
}
