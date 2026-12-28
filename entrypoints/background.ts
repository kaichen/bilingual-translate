import {_service} from "@/entrypoints/providers/service";
import {config, configReady} from "@/entrypoints/config/config";
import {CONTEXT_MENU_IDS} from "@/entrypoints/utils/constant";
import {type BackgroundMessage, type TranslateRequest, type PageState} from "@/entrypoints/utils/messages";
import {microsoftTranslate} from "@/entrypoints/providers/translate/microsoft";
import {providerOf} from "@/entrypoints/providers/registry";

import { chromeAI } from '@/entrypoints/providers/translate/chrome-builtin-ai';

// 原生请求由发送上下文隔离，取消只影响当前页面的任务。
const chromeRequests = new Map<string, AbortController>();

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
            for (const [key, controller] of chromeRequests) {
                if (key.startsWith(`${tabId}:`)) controller.abort(new Error('页面已关闭'));
            }
        });

        browser.runtime.onSuspend?.addListener?.(() => void flushCount());

        // 处理消息：带 type 的是指令消息（穷尽 switch），无 type 的是普通翻译请求（交 _service 分发）
        browser.runtime.onMessage.addListener((message: BackgroundMessage | TranslateRequest, sender: chrome.runtime.MessageSender) => {
            return new Promise(async (resolve, reject) => {
                try {
                    await configReady;
                    const requestOwner = `${sender.tab?.id ?? 'popup'}:${sender.frameId ?? 0}:${sender.documentId ?? ''}`;
                    if ('type' in message) {
                        switch (message.type) {
                            case 'getChromeAIStatus':
                                resolve(await chromeAI.status(message.settings));
                                return;
                            case 'initializeChromeAI':
                                await chromeAI.initialize(message.settings);
                                resolve({ success: true });
                                return;
                            case 'cancelChromeTranslation':
                                chromeRequests.get(`${requestOwner}:${message.requestId}`)?.abort(new Error('翻译已取消'));
                                resolve({ success: true });
                                return;
                            case 'getTranslationState':
                                resolve({ isTranslated: (await getPageState(message.tabId))?.active ?? false });
                                return;
                            case 'pageStateChanged':
                                if (sender.tab?.id) void syncMenu(sender.tab.id, message.state);
                                resolve({ success: true });
                                return;
                            case 'inputBoxTranslation': {
                                // 输入框翻译固定走微软，自动检测源语言、译到指定目标语言（复用 provider 微软核心）
                                const translatedText = await microsoftTranslate(message.text, '', message.targetLang);
                                resolve({ success: true, translatedText });
                                return;
                            }
                        }
                        return;
                    }

                    recordRequest();
                    if (message.chromeAI) {
                        if (!message.requestId) throw new Error('Chrome 翻译请求缺少编号');
                        const key = `${requestOwner}:${message.requestId}`;
                        const controller = new AbortController();
                        chromeRequests.set(key, controller);
                        try {
                            const result = await chromeAI.translate(message.origin, message.chromeAI, controller.signal, message.timeout);
                            resolve({ success: true, result });
                        } catch (error) {
                            resolve({ success: false, error: error instanceof Error ? error.message : String(error), cancelled: controller.signal.aborted });
                        } finally {
                            chromeRequests.delete(key);
                        }
                        return;
                    }

                    // 无 type：普通翻译请求，交 _service 分发；请求可指定服务，未注册的服务直接报错
                    const service = message.service ?? config.service;
                    if (!providerOf(service)) {
                        reject(new Error(`未知的翻译服务：${service}`));
                        return;
                    }
                    _service[service](message)
                        .then(resp => resolve(resp))    // 成功
                        .catch(error => reject(error)); // 失败
                } catch (error) {
                    resolve({ success: false, error: error instanceof Error ? error.message : String(error) });
                }
            });
        });
    }
});
