import {_service} from "@/entrypoints/providers/service";
import {config, configReady, configAvailable} from "@/entrypoints/config/config";
import {CONTEXT_MENU_IDS} from "@/entrypoints/utils/constant";
import {type BackgroundMessage, type TranslateRequest, type PageState} from "@/entrypoints/utils/messages";
import {microsoftTranslate} from "@/entrypoints/providers/translate/microsoft";
import { providerOf, subtitleServiceOf, servicesType } from './providers/registry';
import { providerTask } from './providers/request';
import { validateConfig } from './config/config-check';
import type { TranslationResponse } from './utils/messages';

import { chromeAI } from '@/entrypoints/providers/translate/chrome-builtin-ai';

// 由浏览器提供的文档身份隔离请求。消息中的字段不能指定其他文档。
const requests = new Map<string, AbortController>();

async function translate(message: TranslateRequest, owner: string): Promise<TranslationResponse> {
    const { purpose, origin, service, routeId, requestId, timeout } = message;
    if (!configAvailable) return { success: false, error: '无法读取翻译设置' };
    if (!['page', 'subtitle', 'test'].includes(purpose) || typeof origin !== 'string' || !origin.trim()
        || origin.length > 100_000 || typeof requestId !== 'string' || !requestId || requestId.length > 128) {
        return { success: false, error: '翻译请求无效' };
    }
    const expected = purpose === 'subtitle' ? subtitleServiceOf(config.service) : config.service;
    if (!providerOf(service) || expected !== service || routeId !== config.routeId ||
        (purpose === 'subtitle' && !config.youtubeSubtitle)) {
        return { success: false, error: '翻译设置已变更', cancelled: true };
    }
    if (purpose !== 'subtitle') {
        const status = validateConfig(config);
        if (!status.valid) return { success: false, error: status.reason! };
    }
    const key = `${owner}:${requestId}`;
    if (requests.has(key)) return { success: false, error: '重复的翻译编号' };
    const controller = new AbortController();
    requests.set(key, controller);
    try {
        const task = providerTask(config, service, origin, owner, purpose, controller.signal, timeout);
        recordRequest();
        const result = await _service[service](task);
        task.check();
        return { success: true, result };
    } catch (error) {
        const cancelled = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
        return { success: false, error: error instanceof Error ? error.message : String(error), cancelled,
            retryable: !cancelled && !servicesType.isNativeAI(service) };
    } finally {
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
                    case 'translate':
                        return await translate(message, owner);
                    case 'cancelTranslation':
                        requests.get(`${owner}:${message.requestId}`)?.abort(new Error('翻译已取消'));
                        return { success: true };
                    case 'getChromeAIStatus':
                        return await chromeAI.status(message.settings);
                    case 'initializeChromeAI':
                        await chromeAI.initialize(message.settings);
                        return { success: true };
                    case 'getTranslationState':
                        return { isTranslated: (await getPageState(message.tabId))?.active ?? false };
                    case 'pageStateChanged':
                        if (sender.tab?.id) void syncMenu(sender.tab.id, message.state);
                        return { success: true };
                    case 'inputBoxTranslation': {
                        if (!configAvailable || config.inputBoxTranslationTrigger === 'disabled') throw new Error('输入框翻译未开启');
                        const translatedText = await microsoftTranslate(message.text, '', message.targetLang);
                        return { success: true, translatedText };
                    }
                    default:
                        return { success: false, error: '请刷新网页后重试' };
                }
            } catch (error) {
                return { success: false, error: error instanceof Error ? error.message : String(error) };
            }
        });
    }
});
