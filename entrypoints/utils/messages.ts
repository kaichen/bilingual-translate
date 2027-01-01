import type { Config } from '../config/model';
import type { PagePreferences } from '../config/config';
import type { AIAvailability, ChromeAISettings } from '../providers/chrome-ai-types';

// 本地下载式模型（如 TinyTranslate）的设置与状态契约。
export interface LocalModelSettings {
    sources: string[]; // 需要翻译的原文语言；空数组表示自动检测
    to: string;
}

export interface LocalModelStatus {
    backend?: 'paceapi' | 'webgpu' | 'wasm-mt' | 'wasm-pool' | 'wasm-single';
    backendLabel?: string;
    paceReady?: boolean;
    browserNeedsDownload?: boolean;
    availability: AIAvailability;
    message: string;
    progress?: number;
    detail?: string;
    cachedBytes?: number;
    cachedLanguages?: string[];
}

// content / background / popup 之间的消息契约（可辨识联合，type 为判别字段）。
// 纯类型模块：无运行时代码，价值在编译期对齐收发两端。

// —— 发往 background 的指令消息 ——
export type BackgroundMessage =
    | { type: 'getPagePreferences' }
    | { type: 'savePreferences'; patch: Partial<Config>; expectedRoute?: string }
    | { type: 'clearSiteCache' }
    | { type: 'getChromeAIStatus'; settings: ChromeAISettings }
    | { type: 'initializeChromeAI'; settings: ChromeAISettings }
    | { type: 'getLocalModelStatus'; settings: LocalModelSettings }
    | { type: 'initializeLocalModel'; settings: LocalModelSettings }
    | { type: 'clearLocalModelCache' }
    | { type: 'cancelTranslation'; requestId: string }
    | { type: 'getTranslationState'; tabId: number }
    | { type: 'pageStateChanged'; state?: PageState };

// —— 发往 content 的指令消息 ——
export type ContentMessage =
    | { type: 'pagePreferences'; settings: PagePreferences }
    | { type: 'contextMenuTranslate'; action: 'fullPage' | 'restore' | 'retry' }
    | { type: 'getPageState' }
    | { type: 'getPageDomain' }
    | { type: 'getPageTranslated' }
    | { type: 'clearCache' };

export type ExtMessage = BackgroundMessage | ContentMessage;

export type TranslationPurpose = 'page' | 'subtitle' | 'test' | 'input';
export type RequestPriority = 'interactive' | 'current' | 'visible' | 'prefetch';
export interface RequestBatchOrder {
    /** 单调递增的视野进入批次号；更大表示最近进入，优先执行。 */
    batch: number;
    /** 同一批次内的文档阅读顺序（从上到下，从 0 递增）；更小优先执行。 */
    index: number;
}
export interface TranslateRequest {
    type: 'translate';
    origin: string;
    sourceLanguage?: string;
    service: string;
    routeId: string;
    purpose: TranslationPurpose;
    requestId: string;
    timeout?: number;
    priority?: RequestPriority;
    batchOrder?: RequestBatchOrder;
    useCache?: boolean;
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


export type LocalModelStatusResponse = LocalModelStatus | { success: false; error: string };
export type LocalModelActionResponse = { success: boolean; error?: string };

export type TranslationResponse =
    | { success: true; result: string }
    | { success: false; error: string; cancelled?: boolean; retryable?: boolean };
