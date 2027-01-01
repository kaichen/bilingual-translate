import { describe, expect, it, vi } from 'vitest';
import {
    prepareTinyTranslateInput,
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
