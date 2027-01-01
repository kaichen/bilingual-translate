/**
 * 翻译队列管理模块
 * 控制并发翻译任务的数量，避免同时进行过多翻译请求
 */

import { compareRequestOrder, requestOrder, type RequestOrder } from './priority';
import type { RequestBatchOrder, RequestPriority } from '../utils/messages';
import { TranslationCancelledError } from './errors';

// 注意：本模块刻意不 import config —— 并发上限由 configureQueue 边缘注入，以保持纯队列逻辑可单测

// 队列状态
let activeTranslations = 0; // 当前活跃的翻译任务数量
let pendingTranslations: Array<{ run: () => Promise<any>; cancel: () => void; order: RequestOrder }> = []; // 等待执行的翻译任务队列

// 调试相关
const isDev = process.env.NODE_ENV === 'development';

// 最大并发数由边缘注入（configureQueue），默认 6
let maxConcurrentProvider: () => number = () => 6;

// 由使用方（translateApi）启动时注入实时读取 config 的 provider，使本模块无需 import config
export function configureQueue(getMaxConcurrent: () => number): void {
  maxConcurrentProvider = getMaxConcurrent;
}

// 获取最大并发翻译数量
function getMaxConcurrentTranslations(): number {
  return maxConcurrentProvider() || 6; // 默认值为6
}

/**
 * 添加翻译任务到队列
 * @param translationTask 翻译任务函数, 需要返回Promise
 * @returns 返回一个Promise，当任务执行完成时resolve
 */
export function enqueueTranslation<T>(
  translationTask: () => Promise<T>,
  signal?: AbortSignal,
  priority: RequestPriority = 'visible',
  batchOrder?: RequestBatchOrder,
  onReprioritizeReady?: (update: (priority: RequestPriority, batchOrder?: RequestBatchOrder) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new TranslationCancelledError());

    // 页面和字幕共用并发额度，取消各自任务时只释放所占的名额。
    let running = false;
    let settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      if (running) {
        activeTranslations--;
        if (signal?.aborted) queueMicrotask(processQueue);
        else processQueue();
      } else {
        const index = pendingTranslations.findIndex(item => item.cancel === cancel);
        if (index >= 0) pendingTranslations.splice(index, 1);
      }
    }
    function cancel() {
      reject(new TranslationCancelledError());
      finish();
    }
    async function run() {
      running = true;
      try {
        if (signal?.aborted) throw new TranslationCancelledError();
        resolve(await translationTask());
      } catch (error) {
        reject(error);
      } finally {
        finish();
      }
    }

    function insertPending(entry: { run: () => Promise<any>; cancel: () => void; order: RequestOrder }) {
      const index = pendingTranslations.findIndex(item => compareRequestOrder(item.order, entry.order) > 0);
      if (index < 0) pendingTranslations.push(entry);
      else pendingTranslations.splice(index, 0, entry);
    }

    signal?.addEventListener('abort', cancel, { once: true });
    if (activeTranslations < getMaxConcurrentTranslations()) {
      activeTranslations++;
      void run();
    } else {
      const entry = { run, cancel, order: requestOrder(priority, batchOrder) };
      insertPending(entry);
      onReprioritizeReady?.((nextPriority, nextBatchOrder) => {
        if (running || settled) return;
        const idx = pendingTranslations.indexOf(entry);
        if (idx < 0) return;
        pendingTranslations.splice(idx, 1);
        entry.order = requestOrder(nextPriority, nextBatchOrder);
        insertPending(entry);
      });
    }
  });
}

/**
 * 处理队列中的下一个任务
 */
function processQueue() {
  // 如果有等待的任务，并且活跃任务数量未达到上限，执行下一个任务
  if (pendingTranslations.length > 0 && activeTranslations < getMaxConcurrentTranslations()) {
    const nextTask = pendingTranslations.shift();
    if (nextTask) {
      activeTranslations++;
      nextTask.run().catch(() => {
        // 错误已在任务内部处理，这里仅防止未捕获的Promise异常
      });
    }
  }
}

/**
 * 清空翻译队列
 * 当页面切换或用户手动停止翻译时调用
 */
export function clearTranslationQueue() {
  
  const cancelled = pendingTranslations;
  pendingTranslations = [];
  cancelled.forEach(task => task.cancel());
  // 不重置activeTranslations，让活跃的翻译任务自然完成
}

/**
 * 检查是否可以添加更多任务
 * 当快速扫描页面，判断是否需要暂停扫描时使用
 */
export function canAcceptMoreTasks(): boolean {
  // 如果等待队列太长，返回false表示需要暂停扫描
  const MAX_QUEUE_LENGTH = getMaxConcurrentTranslations() * 3;
  return pendingTranslations.length < MAX_QUEUE_LENGTH;
}

/**
 * 当前队列活动量（只读快照），供 popup 轮询判定「翻译中 / 已完成」
 */
export function getTranslationActivity(): { active: number; pending: number } {
  return { active: activeTranslations, pending: pendingTranslations.length };
}
