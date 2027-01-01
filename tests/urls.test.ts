import { describe, expect, it, vi } from 'vitest';
import { translateWithProtectedUrls } from '../entrypoints/translate/urls';

describe('网址占位与还原', () => {
    it('跳过仅含网址、数字、标点和节点编号的文本', async () => {
        const run = vi.fn();
        const text = '1. ⟦1⟧https://example.com/a⟦/1⟧ · www.example.org/中文';
        expect(await translateWithProtectedUrls(text, run)).toBe(text);
        expect(run).not.toHaveBeenCalled();
    });

    it('多个、重复、带括号和参数的网址按编号调序，不吞正文标点', async () => {
        const a = 'HTTPS://Example.Com:8443/A_(B)?q=$&v=%2F#X';
        const b = 'www.example.org/文档';
        const run = vi.fn(async () => '先看⟦2⟧，再看（⟦1⟧）和⟦3⟧。');
        expect(await translateWithProtectedUrls(`Read (${a}), ${b}，then ${a}.`, run))
            .toBe(`先看${b}，再看（${a}）和${a}。`);
        expect(run).toHaveBeenCalledWith('Read (⟦1⟧), ⟦2⟧，then ⟦3⟧.');
    });

    it('网址含换行提示和内联标签时，所有片段都留在本地', async () => {
        const link = '⟦1⟧⟦2⟧https://example.org/⟦/2⟧⟦3⟧private?key=abc⟦/1⟧';
        const run = vi.fn(async (text: string) => text.replace('Visit', '访问'));
        expect(await translateWithProtectedUrls('Visit ' + link + '!', run)).toBe('访问 ' + link + '!');
        expect(run.mock.calls[0][0]).toMatch(/^Visit ⟦\d+⟧!$/);
    });

    it('链接文字含正文时保留成对的 DOM 编号', async () => {
        const text = '⟦1⟧Visit https://example.org/about⟦/1⟧';
        const run = vi.fn(async (value: string) => value.replace('Visit', '访问'));
        expect(await translateWithProtectedUrls(text, run)).toBe('⟦1⟧访问 https://example.org/about⟦/1⟧');
        expect(run).toHaveBeenCalledWith('⟦1⟧Visit ⟦2⟧⟦/1⟧');
    });

    it.each(['https://example.org/⟦1⟧private?key=abc', 'https://example.org/⟦1⟧private⟦/1⟧'])(
        '保护被内联节点分开的路径，外部括号留给译文：%s', async link => {
            const run = vi.fn(async (text: string) => text.replace('Visit', '访问'));
            expect(await translateWithProtectedUrls('Visit (' + link + ').', run)).toBe('访问 (' + link + ').');
            expect(run).toHaveBeenCalledWith('Visit (⟦2⟧).');
        });

    it.each(['缺失', '重复⟦2⟧⟦2⟧', '变形⟦ 2 ⟧', '错号⟦7⟧', '错误闭合⟦2⟧⟦/2⟧'])(
        '服务返回%s时只重译正文，保留原编号和网址', async bad => {
            const url = 'http://a.test/?id=42';
            const run = vi.fn(async (text: string) => text.toUpperCase()).mockResolvedValueOnce(bad);
            expect(await translateWithProtectedUrls(`⟦1⟧read⟦/1⟧  ${url} now`, run))
                .toBe(`⟦1⟧READ⟦/1⟧  ${url} NOW`);
            expect(run.mock.calls.flat()).toEqual(['⟦1⟧read⟦/1⟧  ⟦2⟧ now', 'read', 'now']);
        });
});
