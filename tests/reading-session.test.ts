import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/entrypoints/config/config', async () => {
  const { Config } = await import('../entrypoints/config/model');
  return { config: { ...new Config({ useCache: false }), validation: { valid: true } } };
});
vi.mock("../entrypoints/main/dom", async importOriginal => ({
  ...await importOriginal<typeof import("../entrypoints/main/dom")>(),
  grabTranslationTarget: (element: Element) => ({ kind: "element", element, host: element, anchor: element, nodes: [element] }),
}));
vi.mock('@/entrypoints/translate/translateApi', () => ({
  translateText: vi.fn(), cancelAllTranslations: vi.fn(), shouldSkipByLanguage: () => false,
}));

import { config } from '../entrypoints/config/config';
import { translateText } from '../entrypoints/translate/translateApi';
import { autoTranslateEnglishPage, handleTranslation, pageResults, restoreOriginalContent } from '../entrypoints/main/trans';
import { retryFailedTranslations } from '../entrypoints/ui/icon';
import { allowsInputTranslation } from '../entrypoints/main/input-translation';

const request = vi.mocked(translateText);
const paragraph = () => document.querySelector('p')!;
async function translate() {
  handleTranslation(0, 0);
  await vi.advanceTimersByTimeAsync(1);
}

describe('阅读时的异步回填', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    request.mockReset();
    config.display = 1;
    document.body.innerHTML = '<article><p>Read the <a href="#trees">forest</a> on a sunny day.</p></article>';
    vi.spyOn(document, 'elementFromPoint').mockImplementation(paragraph);
  });
  afterEach(() => {
    restoreOriginalContent();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('离屏只登记，移除后停止观察，并取消已经可见的段落请求', async () => {
    vi.useRealTimers();
    document.body.innerHTML = '<article><p>A paragraph in view.</p><p>A distant paragraph.</p></article>';
    const [visible, distant] = document.querySelectorAll('p');
    const watched = new Set<Element>();
    let intersect!: (target: Element) => void;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: object[], io: unknown) => void) {
        intersect = target => callback([{ target, isIntersecting: true }], this);
      }
      observe(el: Element) { watched.add(el); }
      unobserve(el: Element) { watched.delete(el); }
      disconnect() { watched.clear(); }
    });
    let resolve!: (text: string) => void;
    request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    autoTranslateEnglishPage();
    expect(watched.has(distant)).toBe(true);
    expect(request).not.toHaveBeenCalled();
    intersect(visible);
    expect(request).toHaveBeenCalledTimes(1);
    const signal = request.mock.calls[0][2]?.signal;
    document.querySelector('article')!.remove();
    await vi.waitFor(() => expect(watched.size).toBe(0), { interval: 5, timeout: 500 });
    expect(signal?.aborted).toBe(true);
    resolve('迟到的译文');
    await Promise.resolve();
    expect(visible.textContent).toBe('A paragraph in view.');
  });

  it('停止后收到的旧结果不能覆盖重新翻译的段落', async () => {
    let finish!: (text: string) => void;
    request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce('新的译文');
    await translate();
    expect(pageResults().busy).toBe(true);
    restoreOriginalContent();
    await translate();
    finish('已停止的译文');
    await vi.advanceTimersByTimeAsync(1);
    expect(paragraph().textContent).toContain('新的译文');
    expect(paragraph().textContent).not.toContain('已停止的译文');
    expect(pageResults()).toMatchObject({ completed: 1, busy: false });
  });

  it('失败节点支持单独重试，错误正文不会进入网页，还原保留可交互的原节点', async () => {
    const link = document.querySelector('a');
    request.mockRejectedValueOnce(new Error('503 private-body')).mockResolvedValueOnce('晴日读森林。');
    await translate();
    expect(pageResults().failed).toBe(1);
    expect(document.body.innerHTML).not.toContain('private-body');
    retryFailedTranslations();
    await vi.advanceTimersByTimeAsync(1);
    expect(pageResults()).toMatchObject({ completed: 1, failed: 0 });
    restoreOriginalContent();
    expect(document.querySelector('a')).toBe(link);
    expect(document.querySelector('.bilingual-translate-failure')).toBeNull();
  });

  it('关闭缓存时仅译文也能再次触发还原，原链接仍是同一节点', async () => {
    config.display = 0;
    const link = document.querySelector('a');
    request.mockResolvedValue('晴日读⟦1⟧森林⟦/1⟧。');
    await translate();
    expect(paragraph().textContent).toBe('晴日读森林。');
    await translate();
    expect(document.querySelector('a')).toBe(link);
    expect(pageResults().completed).toBe(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])('切段前保护长网址和 HN 裸链接，保留普通链接的文字翻译与还原（display=%i）', async display => {
    config.display = display;
    const wiki = 'https://en.wikipedia.org/wiki/Inferno_(operating_system)';
    const long = 'https://example.org/' + 'z'.repeat(1500) + '?q=$&v=%2F#frag';
    paragraph().innerHTML = `Read <a href="#docs">notes</a>: <a href="${wiki}">${wiki}</a> and ${long}.`;
    const original = paragraph().innerHTML;
    const links = Array.from(paragraph().querySelectorAll('a'));
    request.mockImplementation(async text => text.replace('Read', '阅读').replace('notes', '笔记').replace('and', '和'));
    await translate();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toMatch(/^Read ⟦1⟧notes⟦\/1⟧: ⟦\d+⟧ and ⟦\d+⟧\.$/);
    const output = display ? paragraph().querySelector('.bilingual-translate-bilingual-text') : paragraph();
    expect(output?.textContent).toBe(`阅读 笔记: ${wiki} 和 ${long}.`);
    expect(paragraph().querySelectorAll('a')[1]).toBe(links[1]);
    expect(links[1].getAttribute('href')).toBe(wiki);
    restoreOriginalContent();
    expect(paragraph().innerHTML).toBe(original);
  });

  it('全文翻译向下多预译一屏，按最近进入批次优先并提权已排队预取段落', async () => {
    vi.useRealTimers();
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    try {
      document.body.innerHTML = [
        '<article>',
        '<p id="p1">First visible paragraph.</p>',
        '<p id="p2">Second visible paragraph.</p>',
        '<p id="p3">First lookahead paragraph.</p>',
        '<p id="p4">Second lookahead paragraph.</p>',
        '<p id="p5">Newly entered paragraph.</p>',
        '</article>',
      ].join('');
      const [p1, p2, p3, p4, p5] = Array.from(document.querySelectorAll('p'));
      const rectOf = (top: number, bottom: number) => ({
        top, bottom, left: 0, right: 600, width: 600, height: bottom - top, x: 0, y: top, toJSON() { return {}; },
      });
      const rects = new Map<Element, ReturnType<typeof rectOf>>([
        [p1, rectOf(50, 120)],
        [p2, rectOf(300, 380)],
        [p3, rectOf(900, 980)],
        [p4, rectOf(1300, 1380)],
        [p5, rectOf(1800, 1880)],
      ]);
      for (const [el, rect] of rects) {
        vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => rects.get(el) ?? rect);
      }

      let observedOptions: IntersectionObserverInit | undefined;
      let fire!: (items: Array<{ target: Element; isIntersecting: boolean; boundingClientRect: ReturnType<typeof rectOf> }>) => void;
      vi.stubGlobal('IntersectionObserver', class {
        constructor(callback: (entries: object[], io: unknown) => void, options?: IntersectionObserverInit) {
          observedOptions = options;
          fire = items => callback(items, this);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      });

      const handles = new Map<string, ReturnType<typeof vi.fn>>();
      request.mockImplementation((text, _ctx, opts) => {
        const fn = vi.fn();
        handles.set(text, fn);
        opts?.onScheduleHandle?.(fn);
        return new Promise(() => {});
      });

      autoTranslateEnglishPage();
      expect(observedOptions?.rootMargin).toBe('50px 0px 100% 0px');

      // 故意乱序触发首屏与下方一屏预译区
      fire([
        { target: p4, isIntersecting: true, boundingClientRect: rects.get(p4)! },
        { target: p2, isIntersecting: true, boundingClientRect: rects.get(p2)! },
        { target: p3, isIntersecting: true, boundingClientRect: rects.get(p3)! },
        { target: p1, isIntersecting: true, boundingClientRect: rects.get(p1)! },
      ]);

      expect(request.mock.calls.map(([text, , opts]) => [text, opts?.priority, opts?.batchOrder])).toEqual([
        ['First visible paragraph.', 'visible', { batch: 1, index: 0 }],
        ['Second visible paragraph.', 'visible', { batch: 1, index: 1 }],
        ['First lookahead paragraph.', 'prefetch', { batch: 1, index: 0 }],
        ['Second lookahead paragraph.', 'prefetch', { batch: 1, index: 1 }],
      ]);

      // 模拟向下滚动：p1/p2 滚出上方视口，p3/p4 进入当前视口，p5 作为新批次进入下方一屏预译区
      rects.set(p1, rectOf(-600, -520));
      rects.set(p2, rectOf(-300, -220));
      rects.set(p3, rectOf(100, 180));
      rects.set(p4, rectOf(500, 580));
      rects.set(p5, rectOf(950, 1020));
      fire([{ target: p5, isIntersecting: true, boundingClientRect: rects.get(p5)! }]);

      // p3、p4 在旧批次仍排队，新批次滚动后应被提权为 batch: 2 visible（按 top 顺序），p5 为 batch: 2 prefetch
      expect(handles.get('First lookahead paragraph.')).toHaveBeenCalledWith('visible', { batch: 2, index: 0 });
      expect(handles.get('Second lookahead paragraph.')).toHaveBeenCalledWith('visible', { batch: 2, index: 1 });
      const lastCall = request.mock.calls[request.mock.calls.length - 1];
      expect([lastCall[0], lastCall[2]?.priority, lastCall[2]?.batchOrder]).toEqual([
        'Newly entered paragraph.', 'prefetch', { batch: 2, index: 0 },
      ]);
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });
});

it('输入框翻译跳过密码、验证码、支付和只读字段', () => {
  for (const attr of ['type="password"', 'autocomplete="one-time-code"', 'autocomplete="cc-number"', 'name="api_key"', 'readonly']) {
    document.body.innerHTML = '<input ' + attr + '>';
    expect(allowsInputTranslation(document.querySelector('input'))).toBe(false);
  }
  expect(allowsInputTranslation(document.createElement('textarea'))).toBe(true);
});
