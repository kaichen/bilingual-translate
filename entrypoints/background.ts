import { decodeBeam } from './providers/tinytranslate/policy';
import {_service} from "@/entrypoints/providers/service";
import { paceReady } from './providers/tinytranslate/paceapi';
import { config, configReady, configAvailable, savePreferences } from './config/store';
import { pagePreferences } from './config/config';
import { cache } from './translate/cache';
import { buildKey } from './translate/cache-key';
import { translateWithProtectedUrls } from './translate/urls';
import { getDomainKey } from './utils/domain';
import type { ContentMessage } from './utils/messages';
import {CONTEXT_MENU_IDS} from "@/entrypoints/utils/constant";
import {type BackgroundMessage, type TranslateRequest, type PageState} from "@/entrypoints/utils/messages";
import { services } from './config/option';
import { NetworkError } from './providers/network';
import { localModelSettings, providerOf, subtitleServiceOf, servicesType } from './providers/registry';
import { providerTask } from './providers/request';
import { validateConfig } from './config/config-check';
import type { TranslationResponse } from './utils/messages';

import { chromeAI } from '@/entrypoints/providers/translate/chrome-builtin-ai';
import { tinyTranslateHost } from '@/entrypoints/providers/tinytranslate/host';

// 由浏览器提供的文档身份隔离请求。消息中的字段不能指定其他文档。
const requests = new Map<string, AbortController>();

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
    const origin = browser.runtime.getURL('');
    return Boolean(origin && sender.url?.startsWith(origin));
}

function pageOrigin(sender: chrome.runtime.MessageSender) {
    if (sender.tab?.incognito || !sender.url) return;
    const url = new URL(sender.url);
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : undefined;
}

async function notifyPages() {
    const settings = pagePreferences(config, configAvailable);
    const tabs: chrome.tabs.Tab[] = await browser.tabs.query({});
    await Promise.all(tabs.map(tab => {
        if (tab.id == null || tab.discarded) return;
        return browser.tabs.sendMessage(tab.id, { type: 'pagePreferences', settings } satisfies ContentMessage).catch(() => {});
    }));
}

async function translate(message: TranslateRequest, owner: string, site?: string): Promise<TranslationResponse> {
    const { purpose, origin, service, routeId, requestId, timeout } = message;
    if (!configAvailable) return { success: false, error: '无法读取翻译设置' };
    if (!['page', 'subtitle', 'test', 'input'].includes(purpose) || typeof origin !== 'string' || !origin.trim()
        || origin.length > 100_000 || typeof requestId !== 'string' || !requestId || requestId.length > 128) {
        return { success: false, error: '翻译请求无效' };
    }
    const expected = purpose === 'input' ? services.microsoft :
        purpose === 'subtitle' ? subtitleServiceOf(config.service) : config.service;
    if (!providerOf(service) || expected !== service || routeId !== config.routeId ||
        (purpose === 'input' && config.inputBoxTranslationTrigger === 'disabled') ||
        (purpose === 'subtitle' && !config.youtubeSubtitle)) {
        return { success: false, error: '翻译设置已变更', cancelled: true };
    }
    if (purpose === 'page' || purpose === 'test') {
        const status = validateConfig(config);
        if (!status.valid) return { success: false, error: status.reason! };
    }
    const key = `${owner}:${requestId}`;
    if (requests.has(key)) return { success: false, error: '重复的翻译编号' };
    const controller = new AbortController();
    requests.set(key, controller);
    const onDevice = servicesType.isOnDevice(service);
    const budget = typeof timeout === 'number' && timeout > 0 ? Math.min(timeout, 45_000) : 45_000;
    // 本机执行器从推理开始计时。云端排队、网络请求、重试共享同一个截止时间。
    const timer = onDevice ? undefined : setTimeout(() => controller.abort(new DOMException('翻译请求超时', 'TimeoutError')), budget);
    try {
        const priority = purpose === 'input' || purpose === 'test' ? 'interactive' : message.priority;
        const batchOrder = priority === 'visible' || priority === 'prefetch' ? message.batchOrder : undefined;
        const task = providerTask(config, service, origin, owner, purpose, controller.signal, onDevice ? timeout : budget, priority, batchOrder, message.sourceLanguage);
        // 页面已在切段前占位。字幕、输入框和直接消息在同一服务入口补齐保护。
        const result = await translateWithProtectedUrls(origin, async text => {
            const beam = servicesType.isLocalModel(service) ? decodeBeam(text, purpose, priority) : undefined;
            const ticket = site && config.useCache && message.useCache && (purpose === 'page' || purpose === 'subtitle')
                ? cache.ticket(site, buildKey(text, { ...config, service, beam, sourceLanguages: task.route.sources })) : undefined;
            const cached = ticket && await cache.get(ticket);
            controller.signal.throwIfAborted();
            task.check();
            if (cached && config.useCache) return cached;
            if (purpose !== 'input') recordRequest();
            const output = await _service[service]({ ...task, origin: text });
            controller.signal.throwIfAborted();
            task.check();
            if (ticket && config.useCache && output !== text) await cache.put(ticket, output);
            return output;
        });
        return { success: true, result };
    } catch (error) {
        const reason = controller.signal.reason ?? error;
        const timeout = reason?.name === 'TimeoutError';
        const cancelled = !timeout && (controller.signal.aborted || reason?.name === 'AbortError');
        return { success: false, error: reason?.message ?? '翻译失败', cancelled,
            retryable: timeout || (reason instanceof NetworkError && reason.retryable) };
    } finally {
        clearTimeout(timer);
        requests.delete(key);
    }
}

// 计数由后台内存累计并防抖批量写盘，避免每翻一段都读写 storage.local。
const COUNT_FLUSH_DELAY_MS = 3000;
const COUNT_FLUSH_BATCH = 50;
let pendingCount = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let countWrite = Promise.resolve();

function flushCount() {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (pendingCount === 0 || !browser.storage?.local) return;
    const delta = pendingCount;
    pendingCount = 0;
    countWrite = countWrite.then(async () => {
        const { translationCount = 0 } = await browser.storage.local.get('translationCount');
        await browser.storage.local.set({ translationCount: Number(translationCount) + delta });
    }).catch(() => {
        // 统计失败不影响翻译，把未落盘的增量放回等待下次刷盘
        pendingCount += delta;
    });
}

function recordRequest() {
    if (!browser.storage?.local) return;
    pendingCount += 1;
    if (pendingCount >= COUNT_FLUSH_BATCH) {
        flushCount();
        return;
    }
    if (!flushTimer) {
        flushTimer = setTimeout(flushCount, COUNT_FLUSH_DELAY_MS);
    }
}

async function getPageState(tabId: number): Promise<PageState | undefined> {
    return browser.tabs.sendMessage(tabId, { type: 'getPageState' }).catch(() => undefined);
}

// 菜单在不同标签页间共享，始终以活动页中的实际结果为准。
let menuRevision = 0;
async function syncMenu(tabId: number, prefetchedState?: PageState) {
    if (!browser.contextMenus) return;
    const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id !== tabId) return;
    const revision = ++menuRevision;
    const state = prefetchedState ?? await getPageState(tabId);
    if (revision !== menuRevision) return;
    const canRestore = !!(state?.active || state?.busy || state?.completed || state?.failed);
    await Promise.all([
        browser.contextMenus.update(CONTEXT_MENU_IDS.TRANSLATE_FULL_PAGE, { enabled: !!state && !state.active }),
        browser.contextMenus.update(CONTEXT_MENU_IDS.RESTORE_ORIGINAL, { enabled: canRestore }),
    ]).catch(() => { /* 扩展更新过程中菜单可能尚未创建 */ });
}

export default defineBackground({
    persistent: {
        safari: false,
    },
    main() {
        if (browser.contextMenus) {
            browser.runtime.onInstalled.addListener(async () => {
                await browser.contextMenus.removeAll();
                const parentId = 'bilingualtranslate-parent';
                browser.contextMenus.create({ id: parentId, title: '双语翻译', contexts: ['page', 'selection'] });
                browser.contextMenus.create({ id: CONTEXT_MENU_IDS.TRANSLATE_FULL_PAGE, title: '翻译此页', parentId, contexts: ['page', 'selection'] });
                browser.contextMenus.create({ id: CONTEXT_MENU_IDS.RESTORE_ORIGINAL, title: '显示原文', parentId, contexts: ['page', 'selection'], enabled: false });
            });
            browser.contextMenus.onClicked.addListener(async (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => {
                if (!tab?.id) return;
                const action = info.menuItemId === CONTEXT_MENU_IDS.TRANSLATE_FULL_PAGE ? 'fullPage' : 'restore';
                await browser.tabs.sendMessage(tab.id, { type: 'contextMenuTranslate', action }).catch(() => {});
                void syncMenu(tab.id);
            });
            browser.tabs.onActivated.addListener((info: { tabId: number }) => void syncMenu(info.tabId));
            browser.tabs.onUpdated.addListener((id: number, info: { status?: string }) => {
                if (info.status === 'complete') void syncMenu(id);
            });
        }

        // 监听标签页关闭事件，清理状态
        browser.tabs.onRemoved.addListener((tabId: any) => {
            for (const [key, controller] of requests) {
                if (key.startsWith(`${tabId}:`)) controller.abort(new Error('页面已关闭'));
            }
        });

        browser.runtime.onSuspend?.addListener?.(() => void flushCount());

        browser.runtime.onMessage.addListener(async (message: BackgroundMessage | TranslateRequest, sender: chrome.runtime.MessageSender) => {
            if (!message || typeof message !== 'object') return;
            await configReady;
            const owner = `${sender.tab?.id ?? 'popup'}:${sender.frameId ?? 0}:${sender.documentId ?? ''}`;
            try {
                switch (message.type) {
                    case 'getPagePreferences': {
                        const site = sender.url && getDomainKey(sender.url);
                        return pagePreferences(config, configAvailable, config.autoTranslate ||
                            Boolean(site && config.autoTranslateDomains.includes(site)));
                    }
                    case 'savePreferences': {
                        if (!isExtensionPage(sender)) throw new Error('设置只能由扩展页面修改');
                        const saved = await savePreferences(message.patch, message.expectedRoute);
                        if (servicesType.isLocalModel(saved.service) && message.patch.service) {
                            void tinyTranslateHost.warmup(localModelSettings(saved)).catch(() => {});
                        }
                        await notifyPages().catch(() => {});
                        return { success: true, config: saved };
                    }
                    case 'clearSiteCache': {
                        const site = pageOrigin(sender);
                        if (site) await cache.clear(site);
                        return { success: true };
                    }
                    case 'translate':
                        return await translate(message, owner, pageOrigin(sender));
                    case 'cancelTranslation':
                        requests.get(`${owner}:${message.requestId}`)?.abort(new Error('翻译已取消'));
                        return { success: true };
                    case 'getChromeAIStatus':
                        return await chromeAI.status(message.settings);
                    case 'initializeChromeAI':
                        await chromeAI.initialize(message.settings);
                        return { success: true };
                    case 'getLocalModelStatus': {
                        const trusted = isExtensionPage(sender);
                        const settings = trusted ? message.settings : localModelSettings(config);
                        const status = await tinyTranslateHost.getStatus(settings);
                        if (configAvailable && config.tinyTranslatePaceApi.enabled &&
                            (trusted || (servicesType.isLocalModel(config.service) && status.availability === 'downloadable'))) {
                            status.paceReady = await paceReady(config.tinyTranslatePaceApi, settings);
                            if (status.paceReady && status.availability === 'downloadable') {
                                status.browserNeedsDownload = true;
                                status.availability = 'available';
                                status.message = '本地翻译已就绪';
                            }
                        }
                        if (trusted) return status;
                        return { availability: status.availability, message: status.message };
                    }
                    case 'initializeLocalModel': {
                        if (!isExtensionPage(sender)) throw new Error('本地模型只能由扩展页面下载');
                        await tinyTranslateHost.initialize(message.settings);
                        if (servicesType.isLocalModel(config.service)) void tinyTranslateHost.warmup(message.settings).catch(() => {});
                        return { success: true };
                    }
                    case 'clearLocalModelCache': {
                        if (!isExtensionPage(sender)) throw new Error('本地模型缓存只能由扩展页面清除');
                        await tinyTranslateHost.clearCache();
                        return { success: true };
                    }
                    case 'getTranslationState':
                        return { isTranslated: (await getPageState(message.tabId))?.active ?? false };
                    case 'pageStateChanged':
                        if (sender.tab?.id) void syncMenu(sender.tab.id, message.state);
                        return { success: true };
                    default:
                        return { success: false, error: '请刷新网页后重试' };
                }
            } catch (error) {
                return { success: false, error: error instanceof Error ? error.message : String(error) };
            }
        });
    }
});
