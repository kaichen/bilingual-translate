import { describe, expect, it, beforeEach } from "vitest";
import {
  configureQueue,
  enqueueTranslation,
  canAcceptMoreTasks,
  clearTranslationQueue,
} from "../entrypoints/translate/translateQueue";

// translateQueue 不再 import config（并发上限经 configureQueue 注入）→ 可直接单测。

describe("translateQueue — 并发控制（注入 max）", () => {
  beforeEach(() => {
    clearTranslationQueue();
    configureQueue(() => 2); // 注入并发上限 2
  });

  it("注入的并发上限生效：同时活跃数不超过 2", async () => {
    let active = 0;
    let maxActive = 0;
    const task = () => new Promise<string>(resolve => {
      active++;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => { active--; resolve("ok"); }, 15);
    });

    await Promise.all(Array.from({ length: 6 }, () => enqueueTranslation(task)));

    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it("透传任务结果", async () => {
    await expect(enqueueTranslation(async () => "hello")).resolves.toBe("hello");
  });

  it("任务抛错 → reject，且不卡住后续任务", async () => {
    await expect(enqueueTranslation(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(enqueueTranslation(async () => "after")).resolves.toBe("after");
  });

  it('取消时等待任务也结束，活跃任务继续正常结算', async () => {
    configureQueue(() => 1);
    let release!: () => void;
    const first = enqueueTranslation(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = enqueueTranslation(async () => '不应执行');
    const cancelled = expect(pending).rejects.toThrow('取消');
    clearTranslationQueue();
    await cancelled;
    release();
    await first;
    await expect(enqueueTranslation(async () => '下一任务')).resolves.toBe('下一任务');
  });

  it("canAcceptMoreTasks 在队列未超 max*3 时为 true", () => {
    expect(canAcceptMoreTasks()).toBe(true);
  });
});

it('停止整页翻译时释放队列名额，字幕仍可完成，旧页面排队项不会启动', async () => {
  configureQueue(() => 1);
  const page = new AbortController();
  const video = new AbortController();
  let finish!: () => void;
  const running = enqueueTranslation(() => new Promise<void>(resolve => { finish = resolve; }), page.signal);
  let started = false;
  const pending = enqueueTranslation(async () => { started = true; }, page.signal);
  const subtitle = enqueueTranslation(async () => '字幕', video.signal);
  const rejected = Promise.all([running, pending].map(item => expect(item).rejects.toThrow('取消')));
  page.abort();
  await rejected;
  await expect(subtitle).resolves.toBe('字幕');
  expect(started).toBe(false);
  finish();
});

describe("translateQueue — 滚动批次最近优先与提权", () => {
  beforeEach(() => {
    clearTranslationQueue();
    configureQueue(() => 1);
  });

  it("最近进入批次优先于旧批次，同批次内 visible 先于 prefetch 并按阅读顺序执行", async () => {
    let release!: () => void;
    const gate = enqueueTranslation(() => new Promise<void>(resolve => { release = resolve; }), undefined, 'visible', { batch: 1, index: 0 });
    const order: string[] = [];
    const push = (label: string) => async () => { order.push(label); };

    const tasks = [
      enqueueTranslation(push('b1-v-0'), undefined, 'visible', { batch: 1, index: 1 }),
      enqueueTranslation(push('b1-p-0'), undefined, 'prefetch', { batch: 1, index: 0 }),
      enqueueTranslation(push('b2-p-1'), undefined, 'prefetch', { batch: 2, index: 1 }),
      enqueueTranslation(push('b2-v-1'), undefined, 'visible', { batch: 2, index: 1 }),
      enqueueTranslation(push('b2-v-0'), undefined, 'visible', { batch: 2, index: 0 }),
      enqueueTranslation(push('b2-p-0'), undefined, 'prefetch', { batch: 2, index: 0 }),
      enqueueTranslation(push('current'), undefined, 'current'),
      enqueueTranslation(push('interactive'), undefined, 'interactive'),
    ];

    release();
    await Promise.all([gate, ...tasks]);

    expect(order).toEqual([
      'interactive',
      'current',
      'b2-v-0',
      'b2-v-1',
      'b2-p-0',
      'b2-p-1',
      'b1-v-0',
      'b1-p-0',
    ]);
  });

  it("排队中的旧批次预取任务可被提权到最新批次 visible 并抢先执行", async () => {
    let release!: () => void;
    const gate = enqueueTranslation(() => new Promise<void>(resolve => { release = resolve; }), undefined, 'visible', { batch: 1, index: 0 });
    const order: string[] = [];
    const push = (label: string) => async () => { order.push(label); };

    let promote!: (priority: 'visible' | 'prefetch', batchOrder?: { batch: number; index: number }) => void;
    const oldPrefetch = enqueueTranslation(
      push('promoted'),
      undefined,
      'prefetch',
      { batch: 1, index: 0 },
      update => { promote = update; },
    );
    const b2Visible = enqueueTranslation(push('b2-v-1'), undefined, 'visible', { batch: 2, index: 1 });
    promote('visible', { batch: 2, index: 0 });

    release();
    await Promise.all([gate, oldPrefetch, b2Visible]);
    expect(order).toEqual(['promoted', 'b2-v-1']);
  });
});
