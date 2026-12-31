import { Config } from './model';
import { validateConfig } from './config-check';

// 内容脚本只拿渲染和触发所需的字段。自动翻译站点列表、服务地址、模型、模板与凭据留在扩展内。
export function pagePreferences(c: Config, available: boolean, autoTranslate = false) {
    const {
        routeId, revision, to, sourceLanguages, service, style, display, theme, animations,
        hotkey, customHotkey, maxConcurrentTranslations, useCache, inputBoxTranslationTrigger,
        inputBoxTranslationTarget, youtubeSubtitle, youtubeDubbing, youtubeDubbingSource,
    } = c;
    return {
        routeId, revision, to, sourceLanguages, service, style, display, theme, animations,
        hotkey, customHotkey, maxConcurrentTranslations, useCache, inputBoxTranslationTrigger,
        inputBoxTranslationTarget, youtubeSubtitle, youtubeDubbing, youtubeDubbingSource,
        autoTranslate: available && autoTranslate,
        validation: available ? validateConfig(c) : { valid: false, reason: '无法读取翻译设置' },
    };
}

export type PagePreferences = ReturnType<typeof pagePreferences>;
export const config = pagePreferences(new Config(), false);
