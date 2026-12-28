/**
 * 翻译API代理模块
 * 整合翻译队列管理，作为翻译函数和后台翻译服务之间的中间层
 */

import { enqueueTranslation, configureQueue } from './translateQueue';
import browser from 'webextension-polyfill';
import { config } from '../config/config';
import { cache, keyOf } from './cache';
import { shouldSkipTranslation } from '../utils/common';
import { TranslationCancelledError } from './errors';
import { chromeEngineOf, servicesType } from '../providers/registry';
import { sendSuccessMessage } from '../ui/tip';
import { PROMPT_BATCH_MAX_SEGMENTS } from '../providers/llm/chrome-prompt';
import type { ChromeTranslationResponse, TranslateRequest } from '../utils/messages';

// 调试相关
const isDev = process.env.NODE_ENV === 'development';

// 把并发上限的实时读取注入翻译队列（队列本身不 import config，保持可单测）
// 原生翻译逐段串行；大模型或支持微批处理的服务放行一批，由后台合并请求。
configureQueue(() => {
  if (servicesType.isNativeAI(config.service)) {
    return chromeEngineOf(config.service) === 'prompt' ? PROMPT_BATCH_MAX_SEGMENTS : 1;
  }
  const batchSize = servicesType.batchSize(config.service);
  return batchSize ? Math.max(config.maxConcurrentTranslations, batchSize) : config.maxConcurrentTranslations;
});
let pageRequests = new AbortController();

interface InFlightEntry {
  promise: Promise<string>;
  waiters: number;
  controller: AbortController;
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

// 页面侧的语言闸。Chrome 本地服务的原文语言过滤交给后台更准的检测器，这里只判断目标语言。
export function shouldSkipByLanguage(text: string): boolean {
  return shouldSkipTranslation(text, config.to, servicesType.isNativeAI(config.service) ? [] : config.sourceLanguages);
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
export async function translateText(origin: string, context: string = document.title, options: TranslateOptions = {}): Promise<string> {
  const {
    maxRetries = 3, 
    retryDelay = 1000, 
    timeout = 45000,
    useCache = config.useCache,
    skipLanguageCheck = false,
  } = options;
  // 本次实际使用的服务：调用方指定的优先（如视频字幕只用机器翻译），否则跟随当前配置
  const currentService = () => options.service ?? config.service;
  const service = currentService();

  // 如果目标语言与当前文本语言相同，直接返回原文
  if (!skipLanguageCheck && shouldSkipByLanguage(origin)) {
    return origin;
  }

  // 检查缓存
  if (useCache) {
    const cachedResult = cache.localGet(origin, service);
    if (cachedResult) {
      if (isDev) {
        console.log('[翻译API] 命中缓存，直接返回缓存结果');
      }
      return cachedResult;
    }
  }

  const signal = options.signal ?? pageRequests.signal;
  if (signal.aborted) throw new TranslationCancelledError();

  const dedupeKey = keyOf(origin, service);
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

  const existing = inFlight.get(dedupeKey);
  if (existing) {
    existing.waiters++;
    return attachWaiter(existing);
  }

  const target = config.to;
  const nativeSettings = servicesType.isNativeAI(service) ? {
    engine: chromeEngineOf(service), sources: [...config.sourceLanguages], to: config.to,
  } : undefined;
  const controller = new AbortController();
  const entry: InFlightEntry = { promise: null as unknown as Promise<string>, waiters: 1, controller };

  // 使用队列处理翻译请求；相同原文和配置快照的并发请求复用同一任务
  entry.promise = enqueueTranslation(async () => {
    // 创建翻译任务
    const translationTask = async (retryCount: number = 0): Promise<string> => {
      if (controller.signal.aborted) throw new TranslationCancelledError();
      try {
        // 原生推理的计时与中止由后台负责，等待跨页面队列时不消耗推理时限。
        let result: string;
        if (nativeSettings) {
          const requestId = crypto.randomUUID();
          const cancel = () => {
            void browser.runtime.sendMessage({ type: 'cancelChromeTranslation', requestId }).catch(() => {});
          };
          controller.signal.addEventListener('abort', cancel, { once: true });
          const slowHint = nativeSettings.engine === 'prompt' ? setTimeout(showSlowModelHint, SLOW_MODEL_HINT_DELAY) : undefined;
          try {
            const response = await browser.runtime.sendMessage({ context, origin, requestId, timeout, chromeAI: nativeSettings } satisfies TranslateRequest) as ChromeTranslationResponse;
            if (!response.success) {
              if (response.cancelled) throw new TranslationCancelledError();
              throw new Error(response.error);
            }
            result = response.result;
          } finally {
            clearTimeout(slowHint);
            controller.signal.removeEventListener('abort', cancel);
          }
        } else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            result = await Promise.race([
              browser.runtime.sendMessage({ context, origin, ...(options.service ? { service: options.service } : {}) } satisfies TranslateRequest),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('翻译请求超时')), timeout);
              }),
            ]) as string;
          } finally { clearTimeout(timer); }
        }

        if (controller.signal.aborted) throw new TranslationCancelledError();
        // 如果翻译结果为空或与原文完全相同，直接返回原文
        if (!result || result === origin) {
          return origin;
        }

        // 缓存翻译结果
        if (useCache && target === config.to && currentService() === service && (!nativeSettings || (servicesType.isNativeAI(currentService())
          && chromeEngineOf(currentService()) === nativeSettings.engine && config.sourceLanguages.join() === nativeSettings.sources.join() && config.to === nativeSettings.to))) {
          cache.localSet(origin, result, service);
        }

        return result;
      } catch (error) {
        if (controller.signal.aborted) throw new TranslationCancelledError();
        // 处理错误，根据重试策略决定是否重试
        if (!nativeSettings && retryCount < maxRetries) {
          if (isDev) {
            console.log(`[翻译API] 翻译失败，${retryCount + 1}/${maxRetries} 次重试，原因:`, error);
          }
          
          // 等待一段时间后重试
          await new Promise(resolve => setTimeout(resolve, retryDelay));
          return translationTask(retryCount + 1);
        }
        
        // 超过最大重试次数，抛出异常
        throw error;
      }
    };

    // 开始执行翻译任务
    return translationTask();
  }, controller.signal).finally(() => {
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
  /** 字幕跟随播放器独立取消。 */
  signal?: AbortSignal;
  /** 最大重试次数 */
  maxRetries?: number;
  /** 重试间隔(毫秒) */
  retryDelay?: number;
  /** 超时时间(毫秒) */
  timeout?: number;
  /** 是否使用缓存 */
  useCache?: boolean;
  /** 调用方已用 shouldSkipByLanguage 判断过原文（传入的可能是 HTML），不再重复检测 */
  skipLanguageCheck?: boolean;
  /** 指定本次使用的翻译服务（缓存键、请求分发都按它）；缺省用 config.service */
  service?: string;
}
