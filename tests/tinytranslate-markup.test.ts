import { describe, expect, it, vi } from 'vitest';
import {
    TINYTRANSLATE_BATCH_LIMITS,
    canJoinTinyTranslateBatch,
    prepareTinyTranslateBatch,
    prepareTinyTranslateInput,
    restoreTinyTranslateBatch,
    restoreTinyTranslateHtml,
    translateWithMarkupProtection,
} from '@/entrypoints/providers/tinytranslate/markup';

describe('tinytranslate/markup — prepareTinyTranslateInput', () => {
    it('无占位符直接走 plain 模式', () => {
        expect(prepareTinyTranslateInput('Hello world')).toEqual({
            mode: 'plain',
            text: 'Hello world',
        });
    });

    it('扁平成对与独立占位符走 html 模式', () => {
        const plan = prepareTinyTranslateInput('Read ⟦1⟧these notes⟦/1⟧ and run ⟦2⟧.');
        expect(plan.mode).toBe('html');
        if (plan.mode === 'html') {
            expect(plan.html).toBe('Read <a href="1">these notes</a> and run <a href="2" />.');
            expect(Array.from(plan.pairedIds)).toEqual(['1']);
            expect(Array.from(plan.atomicIds)).toEqual(['2']);
        }
    });

    it('支持最多 16 个成对 + 16 个独立槽位', () => {
        const paired = Array.from({ length: 16 }, (_, i) => `⟦${i + 1}⟧p${i + 1}⟦/${i + 1}⟧`).join(' ');
        const atomic = Array.from({ length: 16 }, (_, i) => `⟦${i + 17}⟧`).join(' ');
        const plan = prepareTinyTranslateInput(`${paired} ${atomic}`);
        expect(plan.mode).toBe('html');
    });

    it('超过 16 个成对或独立槽位时降级切段纯文本', () => {
        const tooManyPaired = Array.from({ length: 17 }, (_, i) => `⟦${i + 1}⟧p⟦/${i + 1}⟧`).join(' ');
        const tooManyAtomic = Array.from({ length: 17 }, (_, i) => `⟦${i + 1}⟧`).join(' ');
        expect(prepareTinyTranslateInput(tooManyPaired).mode).toBe('segmented');
        expect(prepareTinyTranslateInput(tooManyAtomic).mode).toBe('segmented');
    });

    it('嵌套占位符或成对内含独立占位符降级切段纯文本', () => {
        expect(prepareTinyTranslateInput('Read ⟦1⟧⟦2⟧notes⟦/2⟧⟦/1⟧').mode).toBe('segmented');
        expect(prepareTinyTranslateInput('Read ⟦1⟧a ⟦2⟧ b⟦/1⟧').mode).toBe('segmented');
    });

    it('正文包含 < 或 > 时降级切段纯文本', () => {
        expect(prepareTinyTranslateInput('Use a < b with ⟦1⟧link⟦/1⟧').mode).toBe('segmented');
        expect(prepareTinyTranslateInput('Arrow -> ⟦1⟧next⟦/1⟧').mode).toBe('segmented');
    });
});

describe('tinytranslate/markup — restoreTinyTranslateHtml 与端到端保护', () => {
    it('严格栈式还原并允许槽位随译文重排', () => {
        const plan = prepareTinyTranslateInput('Before ⟦1⟧notes⟦/1⟧ after ⟦2⟧');
        expect(plan.mode).toBe('html');
        if (plan.mode !== 'html') return;

        const restored = restoreTinyTranslateHtml('在 <a href="2" /> 之后阅读 <a href="1">笔记</a>。', plan);
        expect(restored).toBe('在 ⟦2⟧ 之后阅读 ⟦1⟧笔记⟦/1⟧。');
    });

    it.each([
        '丢号 <a href="1">笔记</a>',
        '重复 <a href="2" /> <a href="2" /> <a href="1">笔记</a>',
        '错位 <a href="1"><a href="2" />笔记</a>',
        '残留标签 <a href="1"><b>笔记</b></a> <a href="2" />',
        '泄漏 <a href="1">笔记</a> <a href="2" /> <u0>',
        '未知编号 <a href="1">笔记</a> <a href="9" />',
        '孤立尖括号 <a href="1">笔记</a> <a href="2" /> <',
    ])('异常 HTML 输出返回 null：%s', (bad) => {
        const plan = prepareTinyTranslateInput('Read ⟦1⟧notes⟦/1⟧ and ⟦2⟧');
        expect(plan.mode).toBe('html');
        if (plan.mode !== 'html') return;
        expect(restoreTinyTranslateHtml(bad, plan)).toBeNull();
    });

    it('html 还原失败时自动降级为切段纯文本翻译且不泄漏标签', async () => {
        const calls: Array<{ chunk: string; isHtml: boolean }> = [];
        const result = await translateWithMarkupProtection('Read ⟦1⟧notes⟦/1⟧.', async (chunk, isHtml) => {
            calls.push({ chunk, isHtml });
            if (isHtml) return '已损坏 <b>HTML</b>';
            return `译(${chunk})`;
        });
        expect(calls[0]).toEqual({ chunk: 'Read <a href="1">notes</a>.', isHtml: true });
        expect(calls.slice(1)).toEqual([
            { chunk: 'Read', isHtml: false },
            { chunk: 'notes', isHtml: false },
            { chunk: '.', isHtml: false },
        ]);
        expect(result).toBe('译(Read) ⟦1⟧译(notes)⟦/1⟧译(.)');
    });

    it('纯文本仅调用一次 isHtml=false', async () => {
        const runChunk = vi.fn(async (chunk: string, isHtml: boolean) => {
            expect(isHtml).toBe(false);
            return `TR:${chunk}`;
        });
        expect(await translateWithMarkupProtection('Hello', runChunk)).toBe('TR:Hello');
        expect(runChunk).toHaveBeenCalledTimes(1);
    });

    it('嵌套占位符切段翻译保留空白与所有占位符', async () => {
        const runChunk = vi.fn(async (chunk: string, isHtml: boolean) => {
            expect(isHtml).toBe(false);
            return chunk.toUpperCase();
        });
        const out = await translateWithMarkupProtection('Read ⟦1⟧⟦2⟧notes⟦/2⟧ here⟦/1⟧.', runChunk);
        expect(out).toBe('READ ⟦1⟧⟦2⟧NOTES⟦/2⟧ HERE⟦/1⟧.');
        expect(runChunk).toHaveBeenCalledTimes(4);
    });
});

describe('tinytranslate/markup — 短段微批 nl_html 打包与拆回', () => {
    it('导出实测最优参数常量', () => {
        expect(TINYTRANSLATE_BATCH_LIMITS.page).toEqual({
            maxSegments: 4,
            maxChars: 160,
            maxItemChars: 80,
            delayMs: 15,
        });
        expect(TINYTRANSLATE_BATCH_LIMITS.subtitle).toEqual({
            maxSegments: 2,
            maxChars: 160,
            maxItemChars: 80,
            delayMs: 15,
        });
    });

    it('canJoinTinyTranslateBatch 拦截超长、多行、尖括号、空白与嵌套/非法标记', () => {
        expect(canJoinTinyTranslateBatch('Settings', 80)).toBe(true);
        expect(canJoinTinyTranslateBatch('Open ⟦1⟧docs⟦/1⟧', 80)).toBe(true);
        expect(canJoinTinyTranslateBatch('a'.repeat(80), 80)).toBe(true);
        expect(canJoinTinyTranslateBatch('a'.repeat(81), 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('line1\nline2', 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('line1\r\nline2', 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('a < b', 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('a > b', 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('   ', 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('⟦1⟧⟦2⟧nested⟦/2⟧⟦/1⟧', 80)).toBe(false);
        expect(canJoinTinyTranslateBatch('broken ⟦1⟧open', 80)).toBe(true);
        expect(canJoinTinyTranslateBatch('stray ⟦ bracket', 80)).toBe(false);
    });

    it('纯文本批走 isHtml=false 并保留每段首尾空白', () => {
        const plan = prepareTinyTranslateBatch(['  Home ', 'Settings', 'Sign out\t', 'Help']);
        expect(plan).not.toBeNull();
        if (!plan) return;
        expect(plan.isHtml).toBe(false);
        expect(plan.text).toBe('Home\nSettings\nSign out\nHelp');

        const restored = restoreTinyTranslateBatch(' 首页 \n设置\n退出登录\n 帮助 ', plan);
        expect(restored).toEqual(['  首页 ', '设置', '退出登录\t', '帮助']);
    });

    it('混合 HTML 批按 m{segIdx}_{id} 隔离各段槽位并严格还原', () => {
        const plan = prepareTinyTranslateBatch([
            'Save',
            'Read ⟦1⟧docs⟦/1⟧',
            '  Go ⟦1⟧home⟦/1⟧ ⟦2⟧ ',
        ]);
        expect(plan).not.toBeNull();
        if (!plan) return;
        expect(plan.isHtml).toBe(true);
        expect(plan.pairedCount).toBe(2);
        expect(plan.atomicCount).toBe(1);
        expect(plan.text).toBe(
            'Save\nRead <a href="m1_1">docs</a>\nGo <a href="m2_1">home</a> <a href="m2_2" />',
        );

        const restored = restoreTinyTranslateBatch(
            '保存\n阅读<a href="m1_1">文档</a>\n<a href="m2_2" /> 返回<a href="m2_1">首页</a>',
            plan,
        );
        expect(restored).toEqual([
            '保存',
            '阅读⟦1⟧文档⟦/1⟧',
            '  ⟦2⟧ 返回⟦1⟧首页⟦/1⟧ ',
        ]);
    });

    it('超过整批 16 个成对或独立槽位时返回 null 以便切分', () => {
        const makePaired = (count: number, offset: number) =>
            Array.from({ length: count }, (_, i) => `⟦${offset + i}⟧x⟦/${offset + i}⟧`).join('');
        const makeAtomic = (count: number, offset: number) =>
            Array.from({ length: count }, (_, i) => `⟦${offset + i}⟧`).join('');

        // 8 + 8 = 16 个成对槽位允许打包
        const okPaired = prepareTinyTranslateBatch(
            [makePaired(8, 1), makePaired(8, 1)],
            { maxSegments: 4, maxChars: 500, maxItemChars: 200 },
        );
        expect(okPaired?.pairedCount).toBe(16);

        // 8 + 9 = 17 个成对槽位超限返回 null
        expect(prepareTinyTranslateBatch(
            [makePaired(8, 1), makePaired(9, 1)],
            { maxSegments: 4, maxChars: 500, maxItemChars: 200 },
        )).toBeNull();

        // 8 + 9 = 17 个独立槽位超限返回 null
        expect(prepareTinyTranslateBatch(
            [makeAtomic(8, 1), makeAtomic(9, 1)],
            { maxSegments: 4, maxChars: 500, maxItemChars: 200 },
        )).toBeNull();

        // 打包后字符数超 maxChars 返回 null
        expect(prepareTinyTranslateBatch(
            ['a'.repeat(80), 'b'.repeat(80)],
            { maxSegments: 4, maxChars: 160, maxItemChars: 80 },
        )).toBeNull(); // 80 + 1('\n') + 80 = 161 > 160
    });

    it.each([
        ['错行（少一行）', '保存\n阅读<a href="m1_1">文档</a>'],
        ['错行（多一行）', '保存\n阅读<a href="m1_1">文档</a>\n去<a href="m2_1">首页</a>\n多余'],
        ['空行', '保存\n   \n去<a href="m2_1">首页</a>'],
        ['跨段标签（m1 出现在段 0）', '保存<a href="m1_1">x</a>\n阅读文档\n去<a href="m2_1">首页</a>'],
        ['跨段标签（m2 出现在段 1）', '保存\n阅读<a href="m2_1">文档</a>\n去<a href="m1_1">首页</a>'],
        ['跨段未闭合标签', '保存\n阅读<a href="m1_1">文档\n去<a href="m2_1">首页</a></a>'],
        ['残余 HTML 标签', '保存\n阅读<b><a href="m1_1">文档</a></b>\n去<a href="m2_1">首页</a>'],
        ['缺失槽位', '保存\n阅读文档\n去<a href="m2_1">首页</a>'],
        ['重复槽位', '保存\n阅读<a href="m1_1">文档</a><a href="m1_1">文档</a>\n去<a href="m2_1">首页</a>'],
        ['原始无前缀 href', '保存\n阅读<a href="1">文档</a>\n去<a href="m2_1">首页</a>'],
        ['孤立尖括号', '保存 <\n阅读<a href="m1_1">文档</a>\n去<a href="m2_1">首页</a>'],
    ])('restoreTinyTranslateBatch 校验失败返回 null：%s', (_name, bad) => {
        const plan = prepareTinyTranslateBatch([
            'Save',
            'Read ⟦1⟧docs⟦/1⟧',
            'Go ⟦1⟧home⟦/1⟧',
        ]);
        expect(plan).not.toBeNull();
        if (!plan) return;
        expect(restoreTinyTranslateBatch(bad, plan)).toBeNull();
    });
});
