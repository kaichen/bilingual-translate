import { validateConfig } from './config-check';
import { sendErrorMessage } from '../ui/tip';
import { config } from './config';
import { nativeSettings, servicesType } from '../providers/registry';
import type { BackgroundMessage } from '../utils/messages';
import type { ChromeAIStatus } from '../providers/chrome-ai-types';

// 整页只检查一次。长按连续翻译时复用已就绪的语言组合。
let readyModel = '';
export async function checkConfig(): Promise<boolean> {
    const { valid, reason } = validateConfig(config);
    if (!valid) {
        if (reason) sendErrorMessage(reason + '。请在扩展设置中检查翻译服务。');
        return false;
    }
    if (!servicesType.isNativeAI(config.service)) return true;

    const settings = nativeSettings(config);
    const key = JSON.stringify(settings);
    if (readyModel === key) return true;
    try {
        const response = await browser.runtime.sendMessage({ type: 'getChromeAIStatus', settings } satisfies BackgroundMessage) as ChromeAIStatus;
        if (response.availability === 'available') {
            readyModel = key;
            return true;
        }
    } catch { /* 统一引导用户检查模型 */ }
    sendErrorMessage('本地模型未就绪，请打开扩展设置，在「翻译服务」中检查模型。');
    return false;
}
