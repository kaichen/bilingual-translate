import { sendErrorMessage } from '../ui/tip';
import { config } from './config';
import { localModelSettings, nativeSettings, servicesType } from '../providers/registry';
import type { BackgroundMessage, LocalModelStatusResponse } from '../utils/messages';
import type { ChromeAIStatus } from '../providers/chrome-ai-types';

// 整页只检查一次。长按连续翻译时复用已就绪的服务与语言组合。
let readyModel = '';
export function resetReadyModelCache() {
    readyModel = '';
}
export async function checkConfig(): Promise<boolean> {
    const { valid, reason } = config.validation;
    if (!valid) {
        if (reason) sendErrorMessage(reason + '。请在扩展设置中检查翻译服务。');
        return false;
    }
    if (!servicesType.isOnDevice(config.service)) return true;

    const isLocalModel = servicesType.isLocalModel(config.service);
    const settings = isLocalModel ? localModelSettings(config) : nativeSettings(config);
    const key = JSON.stringify([config.service, settings]);
    if (readyModel === key) return true;
    try {
        const message: BackgroundMessage = isLocalModel
            ? { type: 'getLocalModelStatus', settings }
            : { type: 'getChromeAIStatus', settings: nativeSettings(config) };
        const response = await browser.runtime.sendMessage(message) as ChromeAIStatus | LocalModelStatusResponse;
        if (response && 'availability' in response && response.availability === 'available') {
            readyModel = key;
            return true;
        }
    } catch { /* 统一引导用户检查模型 */ }
    sendErrorMessage(isLocalModel
        ? '本地模型未就绪，请打开扩展设置，在「翻译服务」中下载或检查模型。'
        : '本地模型未就绪，请打开扩展设置，在「翻译服务」中检查模型。');
    return false;
}
