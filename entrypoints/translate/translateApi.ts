import { decodeBeam } from '../providers/tinytranslate/policy';
/**
 * 翻译API代理模块
 * 整合翻译队列管理，作为翻译函数和后台翻译服务之间的中间层
 */

import { compareRequestOrder, requestOrder, type RequestOrder } from './priority';
import { enqueueTranslation, configureQueue } from './translateQueue';
import browser from 'webextension-polyfill';
import { nextRequestId } from './request-id';
import { config } from '../config/config';
import { shouldSkipTranslation } from '../utils/common';
import { TranslationCancelledError } from './errors';
import { chromeEngineOf, providerOf, servicesType } from '../providers/registry';
import { sendSuccessMessage } from '../ui/tip';
import { PROMPT_BATCH_MAX_SEGMENTS } from '../providers/llm/chrome-prompt';
import type { TranslationResponse, TranslateRequest, RequestBatchOrder, RequestPriority } from '../utils/messages';

// 把并发上限的实时读取注入翻译队列（队列本身不 import config，保持可单测）
// 原生翻译按引擎决定并发；本地下载模型放行声明的微批上限以便流水线供料；大模型或支持微批处理的云端服务放行一批，由后台合并请求。
configureQueue(() => {
  if (servicesType.isNativeAI(config.service)) {
    return chromeEngineOf(config.service) === 'prompt' ? PROMPT_BATCH_MAX_SEGMENTS : 1;
  }
  if (servicesType.isLocalModel(config.service)) {
    const provider = providerOf(config.service);
    return (provider?.batchSize ?? 1) * (provider?.workers?.() ?? 1);
  }
  const batchSize = servicesType.batchSize(config.service);
  return batchSize ? Math.max(config.maxConcurrentTranslations, batchSize) : config.maxConcurrentTranslations;
});
let pageRequests = new AbortController();

interface InFlightEntry {
  promise: Promise<string>;
  waiters: number;
  controller: AbortController;
  order: RequestOrder;
  reprioritize?: (priority: RequestPriority, batchOrder?: RequestBatchOrder) => void;
}
const inFlight = new Map<string, InFlightEntry>();

// 后台空闲被回收后，本地大模型要重新加载；等待较久时提示一次，避免用户以为卡死。
const SLOW_MODEL_HINT_DELAY = 3000;
const SLOW_MODEL_HINT_INTERVAL = 30_000;
let lastSlowModelHint = 0;
function showSlowModelHint() {
  if (Date.now() - lastSlowModelHint < SLOW_MODEL_HINT_INTERVAL) return;
  lastSlowModelHint = Date.now();
  sendSuccessMessage('本地大模型处理中，首次加载较慢，请稍候…');
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', cancelAllTranslations);

// 页面侧的语言闸。仅 Chrome 原生服务将原文语言过滤交给后台检测器，本地下载模型保留常规 sourceLanguages 页面闸。
export function shouldSkipByLanguage(text: string, sourceLanguage?: string): boolean {
  const sources = servicesType.isNativeAI(config.service) ? [] : config.sourceLanguages;
  if (sourceLanguage) return sourceLanguage === config.to || (sources.length > 0 && !sources.includes(sourceLanguage));
  return shouldSkipTranslation(text, config.to, sources);
}

/**
 * 翻译API的统一入口
 * 所有翻译请求都应该通过此函数发送，以便集中管理队列和重试逻辑
 * 
 * @param origin 原始文本
 * @param context 上下文信息，通常是页面标题
 * @param options 翻译选项
 * @returns 翻译结果的Promise
 */
export async function translateText(origin: string, _context: string = '', options: TranslateOptions = {}): Promise<string> {
  const {
    timeout = 45000,
    useCache = config.useCache,
    skipLanguageCheck = false,
  } = options;
  // 本次实际使用的服务：调用方指定的优先（如视频字幕只用机器翻译），否则跟随当前配置
  const currentService = () => options.service ?? config.service;
  const service = currentService();
  const routeId = config.routeId;
  const purpose = options.service ? 'subtitle' : 'page';

  // 如果目标语言与当前文本语言相同，直接返回原文
  if (!skipLanguageCheck && shouldSkipByLanguage(origin, options.sourceLanguage)) {
    return origin;
  }

  // 单段失效只取消自己的订阅。整页停止时取消所有正文，播放器保留独立生命周期。
  const signal = options.signal && purpose === 'page'
    ? AbortSignal.any([pageRequests.signal, options.signal])
    : options.signal ?? pageRequests.signal;
  if (signal.aborted) throw new TranslationCancelledError();

  const beam = servicesType.isLocalModel(service) ? decodeBeam(origin, purpose, options.priority) : undefined;
  const sourceLanguage = servicesType.isLocalModel(service) ? options.sourceLanguage : undefined;
  const dedupeKey = JSON.stringify([beam, routeId, purpose, service, config.to, sourceLanguage, useCache, origin]);
  const attachWaiter = (entry: InFlightEntry): Promise<string> => {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.waiters--;
        if (entry.waiters <= 0) {
          if (inFlight.get(dedupeKey) === entry) inFlight.delete(dedupeKey);
          entry.controller.abort();
        }
        reject(new TranslationCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        value => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        err => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  };

  const newOrder = requestOrder(options.priority ?? 'visible', options.batchOrder);
  const existing = inFlight.get(dedupeKey);
  if (existing) {
    existing.waiters++;
    if (compareRequestOrder(newOrder, existing.order) < 0) {
      existing.order = newOrder;
      existing.reprioritize?.(options.priority ?? 'visible', options.batchOrder);
    }
    if (existing.reprioritize) options.onScheduleHandle?.(existing.reprioritize);
    return attachWaiter(existing);
  }

  const promptModel = servicesType.isNativeAI(service) && chromeEngineOf(service) === 'prompt';
  const controller = new AbortController();
  const entry: InFlightEntry = { promise: null as unknown as Promise<string>, waiters: 1, controller, order: newOrder };
  let currentPriority = options.priority;
  let currentBatchOrder = options.batchOrder;

  // 使用队列处理翻译请求；相同原文和配置快照的并发请求复用同一任务
  entry.promise = enqueueTranslation(async () => {
    const { signal } = controller;
    const requestId = nextRequestId();
    const cancel = () => {
      void browser.runtime.sendMessage({ type: 'cancelTranslation', requestId }).catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    const slowHint = promptModel ? setTimeout(showSlowModelHint, SLOW_MODEL_HINT_DELAY) : undefined;
    try {
      if (signal.aborted || config.routeId !== routeId) throw new TranslationCancelledError();
      const response = await browser.runtime.sendMessage({
        type: 'translate', origin, service, purpose, routeId, requestId, timeout, sourceLanguage,
        priority: currentPriority, batchOrder: currentBatchOrder, useCache,
      } satisfies TranslateRequest) as TranslationResponse;
      if (signal.aborted || (!response.success && response.cancelled)) throw new TranslationCancelledError();
      if (!response.success) throw new Error(response.error);
      if (config.routeId !== routeId || currentService() !== service) throw new TranslationCancelledError();
      return response.result || origin;
    } finally {
      clearTimeout(slowHint);
      signal.removeEventListener('abort', cancel);
    }
  }, controller.signal, options.priority, options.batchOrder, update => {
    const wrapped = (nextPriority: RequestPriority, nextBatchOrder?: RequestBatchOrder) => {
      currentPriority = nextPriority;
      currentBatchOrder = nextBatchOrder;
      update(nextPriority, nextBatchOrder);
    };
    entry.reprioritize = wrapped;
    options.onScheduleHandle?.(wrapped);
  }).finally(() => {
    if (inFlight.get(dedupeKey) === entry) inFlight.delete(dedupeKey);
  });

  inFlight.set(dedupeKey, entry);
  return attachWaiter(entry);
}

/**
 * 当用户离开页面或主动取消翻译时，清空翻译队列
 */
export function cancelAllTranslations() {
  pageRequests.abort();
  pageRequests = new AbortController();
}

/**
 * 翻译参数接口
 */
export interface TranslateOptions {
  /** 站点在当前正文块上明确标注的原文语言。 */
  sourceLanguage?: string;
  /** 字幕跟随播放器独立取消。 */
  signal?: AbortSignal;
  priority?: RequestPriority;
  /** 滚动进入批次与阅读顺序，供队列按最近批次优先调度。 */
  batchOrder?: RequestBatchOrder;
  /** 任务仍在排队时回传重排句柄，便于已预取段落滑入视口后提权。 */
  onScheduleHandle?: (update: (priority: RequestPriority, batchOrder?: RequestBatchOrder) => void) => void;
  /** 超时时间(毫秒) */
  timeout?: number;
  /** 是否使用缓存 */
  useCache?: boolean;
  /** 调用方已用 shouldSkipByLanguage 判断过原文（传入的可能包含节点编号），不再重复检测 */
  skipLanguageCheck?: boolean;
  /** 指定本次使用的翻译服务（缓存键、请求分发都按它）；缺省用 config.service */
  service?: string;
}
