import type { ChromeAISettings } from '../providers/chrome-ai-types';

// content / background / popup 之间的消息契约（可辨识联合，type 为判别字段）。
// 纯类型模块：无运行时代码，价值在编译期对齐收发两端。

// —— 发往 background 的指令消息 ——
export type BackgroundMessage =
    | { type: 'getChromeAIStatus'; settings: ChromeAISettings }
    | { type: 'initializeChromeAI'; settings: ChromeAISettings }
    | { type: 'cancelChromeTranslation'; requestId: string }
    | { type: 'getTranslationState'; tabId: number }
    | { type: 'pageStateChanged'; state?: PageState }
    | { type: 'inputBoxTranslation'; text: string; targetLang: string };

// —— 发往 content 的指令消息 ——
export type ContentMessage =
    | { type: 'contextMenuTranslate'; action: 'fullPage' | 'restore' | 'retry' }
    | { type: 'getPageState' }
    | { type: 'getPageDomain' }
    | { type: 'getPageTranslated' }
    | { type: 'clearCache' };

export type ExtMessage = BackgroundMessage | ContentMessage;

// 无 type 的普通翻译请求（content → background 默认分支，经 _service 分发）
export interface TranslateRequest {
    context: string;
    origin: string;
    service?: string; // 指定分发的服务（如视频字幕固定用机器翻译）；缺省用 config.service
    requestId?: string;
    timeout?: number;
    chromeAI?: ChromeAISettings;
}

// —— 响应 ——
export interface TranslationStateResponse {
    isTranslated?: boolean;
}

export interface ContextMenuTranslateResponse {
    status?: string;
    action?: string;
    reason?: string;
}

// 当前页面实际显示的结果，独立于后台队列和弹窗的生命周期。
export interface PageState {
    domain: string;
    active: boolean;
    busy: boolean;
    completed: number;
    failed: number;
    subtitles: 'off' | 'cc' | 'waiting' | 'translating' | 'translated' | 'original' | 'failed' | null;
}

// 当前页面站点 key（content 用 getDomainKey 计算，popup 据此做「始终翻译此网站」开关）
export interface PageDomainResponse {
    domain: string;
}

// 当前页是否处于全文翻译态（content 的 isAutoTranslating，popup 按钮据此同步，含常开自动翻译）
export interface PageTranslatedResponse {
    translated: boolean;
}

export interface InputBoxTranslationResponse {
    success: boolean;
    translatedText?: string;
    error?: string;
}

export type ChromeTranslationResponse =
    | { success: true; result: string }
    | { success: false; error: string; cancelled?: boolean };
