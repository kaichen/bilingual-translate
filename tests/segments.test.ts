import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTranslation, captureSegment, plainTranslation, splitSegment, stillCurrent } from '../entrypoints/main/segments';
import { collectTranslationTargets, insertTranslationNodeForTarget, resetTranslationTargetDom, type TranslationTarget } from '../entrypoints/main/dom';

function render(markup: string): TranslationTarget {
    document.body.innerHTML = '<article><p>' + markup + '</p></article>';
    const host = document.querySelector('p')!;
    return { kind: 'element', element: host, host, anchor: host, nodes: [host] };
}

describe('段落文本协议', () => {
    beforeEach(() => {
        (window as Window & { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL('https://example.com/');
    });

    it('原文不含属性、控件、代码、隐藏与不可译后代，祖先限制同样生效', () => {
        const target = render('Read $& <a href="/private" data-id="private">these notes</a> ' +
            '<code>private</code><span hidden>private</span><span aria-hidden="true">private</span>' +
            '<i class="notranslate">private</i><span style="display:none">private</span><button>private</button>' +
            '<span translate="no">private</span><span contenteditable="true">private</span>');
        const segment = captureSegment(target);
        expect(segment.text).toContain('Read $& ⟦1⟧these notes⟦/1⟧');
        expect(segment.text).not.toMatch(/private|<|href/);
        expect(segment.source).toBe('Read $& these notes');
        target.host.parentElement!.setAttribute('contenteditable', 'true');
        expect(captureSegment(target).text).toBe('');
    });

    it('调序沿用原节点，点击事件和网页后续更新的地址不变，可重复还原', () => {
        const target = render('Read <a href="#old"><em>the guide</em></a> before running <code>npm</code>.');
        const original = Array.from(target.host.childNodes);
        const link = document.querySelector('a')!;
        const click = vi.fn((e: Event) => e.preventDefault());
        link.addEventListener('click', click);
        const segment = captureSegment(target);
        link.href = '#new';
        const undo = applyTranslation(segment, '执行 ⟦3⟧ 前请阅读⟦1⟧⟦2⟧指南⟦/2⟧⟦/1⟧。')!;
        expect(target.host.textContent).toBe('执行 npm 前请阅读指南。');
        expect(document.querySelector('a')).toBe(link);
        link.click();
        expect(click).toHaveBeenCalledOnce();
        undo();
        undo();
        expect(Array.from(target.host.childNodes).every((n, i) => n === original[i])).toBe(true);
        expect(link.getAttribute('href')).toBe('#new');
        expect(target.host.textContent).toBe('Read the guide before running npm.');
    });

    it.each(['丢号', '⟦1⟧重复⟦/1⟧⟦1⟧重复⟦/1⟧', '⟦1⟧⟦2⟧错位⟦/1⟧⟦/2⟧', '⟦8⟧未知编号', '<img src="new">'])(
        '拒绝结构损坏的译文 %s', result => {
            const target = render('Read <a href="/original"><b>this book</b></a> today.');
            const before = target.host.innerHTML;
            const segment = captureSegment(target);
            expect(applyTranslation(segment, result)).toBeNull();
            expect(plainTranslation(segment, result)).not.toContain('⟦');
            expect(target.host.innerHTML).toBe(before);
        });

    it('网页换成同文新节点后丢弃迟到结果，回填后只撤销仍归扩展所有的改动', () => {
        const target = render('Read <b>this book</b> today.');
        const old = captureSegment(target);
        target.host.innerHTML = target.host.innerHTML;
        expect(stillCurrent(target, old)).toBe(false);
        const current = captureSegment(target);
        const undo = applyTranslation(current, '今天读⟦1⟧这本书⟦/1⟧。')!;
        target.host.firstChild!.nodeValue = '网页更新了内容';
        target.host.append('新增文字');
        undo();
        expect(target.host.textContent).toBe('网页更新了内容this book today.新增文字');
    });

    it('HN 仅译文首行独立还原，不动下一段', () => {
        (window as Window & { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL('https://news.ycombinator.com/item?id=1');
        document.body.innerHTML = '<div class="commtext">A long first sentence.<p>Another block of text.</p></div>';
        const [line, block] = collectTranslationTargets(document.body);
        expect(line.kind).toBe('node-group');
        const undo = applyTranslation(captureSegment(line), '首行译文')!;
        expect(line.host.firstChild?.textContent).toBe('首行译文');
        expect(block.host.textContent).toBe('Another block of text.');
        undo();
        expect(line.host.firstChild?.textContent).toBe('A long first sentence.');
    });

    it('X 扫描不改样式，显示和撤销对照保留页面最新的内联样式', () => {
        (window as Window & { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL('https://x.com/home');
        document.body.innerHTML = '<article><div data-testid="tweetText" style="max-height:36px">This is a tweet.</div></article>';
        const before = document.body.innerHTML;
        const [target] = collectTranslationTargets(document.body);
        expect(document.body.innerHTML).toBe(before);
        insertTranslationNodeForTarget(target, document.createElement('span'));
        expect(target.host.classList.contains('bt-expand')).toBe(true);
        target.host.setAttribute('style', 'max-height:72px');
        resetTranslationTargetDom(target);
        expect(target.host.getAttribute('style')).toBe('max-height:72px');
        expect(target.host.classList.contains('bt-expand')).toBe(false);
    });

    it('长文切片不破坏 Unicode、编号和分隔空白', () => {
        const text = 'a'.repeat(1199) + '🌲' + 'b'.repeat(1197) + '⟦1⟧the link⟦/1⟧' + ' Read this sentence. '.repeat(250);
        const parts = splitSegment(text);
        expect(parts.join('')).toBe(text);
        for (const part of parts) {
            expect(part.length).toBeLessThanOrEqual(1200);
            expect(part).not.toMatch(/[\uD800-\uDBFF]$|⟦[^⟧]*$/);
        }
    });
});
