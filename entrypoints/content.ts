import { handleTranslation, autoTranslateEnglishPage, restoreOriginalContent, restyleTranslations, isPageTranslated, pageResults } from "./main/trans";
import { cache } from "./translate/cache";
import { constants } from "@/entrypoints/utils/constant";
import { getCenterPoint } from "@/entrypoints/utils/common";
import './style.css';
import { config, configReady } from "@/entrypoints/config/config";
import { cancelAllTranslations } from "@/entrypoints/translate/translateApi";
import { checkConfig } from "./config/check";
import { validateConfig } from "./config/config-check";
import { retryFailedTranslations } from "./ui/icon";
import { setupInputBoxTranslation } from "./main/input-translation";
import { Config } from "./config/model";
import { getDomainKey } from "@/entrypoints/utils/domain";
import { syncSubtitleSettings, subtitleState } from "@/entrypoints/main/youtube-subtitle";
import { parseHoverHotkey, eventMainKeyToken, isHoverMatch } from "@/entrypoints/main/trigger";
import { type ContentMessage, type BackgroundMessage, type PageState } from "@/entrypoints/utils/messages";

export default defineContentScript({
    matches: ['<all_urls>'],  // 匹配所有页面
    runAt: 'document_end',  // 在页面加载完成后运行
    async main() {
        await configReady // 等待配置加载完成
        setupManualTranslationTriggers();
        setupInputBoxTranslation();
        const domain = getDomainKey(location.href);
        const state = (): PageState => ({ domain, subtitles: subtitleState(), ...pageResults() });
        const notify = () => void browser.runtime.sendMessage({ type: 'pageStateChanged', state: state() } satisfies BackgroundMessage).catch(() => {});
        let revision = 0;
        async function translate(action: 'fullPage' | 'restore' | 'retry') {
            const id = ++revision;
            if (action === 'restore') restoreOriginalContent();
            else if (!await checkConfig() || id !== revision) {
                return { status: 'invalid', reason: validateConfig(config).reason || '请检查本地模型状态。' };
            } else if (action === 'retry') retryFailedTranslations();
            else autoTranslateEnglishPage();
            notify();
            return { status: 'success', action };
        }
        if (config.autoTranslate || config.autoTranslateDomains.includes(domain)) void translate('fullPage');
        syncSubtitleSettings();
        cache.cleaner();

        // 切换语言或服务后停止旧任务，等用户确认再向新服务发请求。纯样式变化无需重新翻译。
        storage.watch<string>('local:config', (value: string | null, previous: string | null) => {
            let next: Config, prev: Config;
            try {
                next = new Config(value ? JSON.parse(value) : {});
                prev = new Config(previous ? JSON.parse(previous) : {});
            } catch {
                restoreOriginalContent();
                return;
            }
            const service = next.service;
            const changed = next.routeId !== prev.routeId || service !== prev.service || next.to !== prev.to
                || next.sourceLanguages?.join() !== prev.sourceLanguages?.join()
                || next.custom !== prev.custom || next.proxy?.[service] !== prev.proxy?.[service]
                || next.model?.[service] !== prev.model?.[service] || next.customModel?.[service] !== prev.customModel?.[service];
            const mode = next.display !== prev.display;
            if (changed || mode) {
                revision++;
                const results = pageResults();
                if (results.active || results.busy || results.completed || results.failed) {
                    restoreOriginalContent();
                    if (mode && !changed && results.active) void translate('fullPage');
                    notify();
                }
            }
            if (next.style !== prev.style) restyleTranslations(next.style);
            if (next.theme !== prev.theme) {
                document.querySelectorAll<HTMLElement>('[data-bt-tip-theme]').forEach(tip => {
                    tip.dataset.btTipTheme = next.theme;
                });
            }
            if (changed || next.youtubeSubtitle !== prev.youtubeSubtitle || next.youtubeDubbing !== prev.youtubeDubbing
                || next.youtubeDubbingSource !== prev.youtubeDubbingSource) syncSubtitleSettings(changed);
        });

        browser.runtime.onMessage.addListener((message: ContentMessage, _sender: unknown, reply: (response?: unknown) => void) => {
            switch (message.type) {
                case 'clearCache':
                    cache.clean();
                    reply({ status: 'success' });
                    break;
                case 'getPageState': reply(state()); break;
                case 'getPageDomain': reply({ domain }); break;
                case 'getPageTranslated': reply({ translated: isPageTranslated() }); break;
                case 'contextMenuTranslate':
                    void translate(message.action).then(reply, () => reply({ status: 'error', reason: '翻译失败，请刷新网页后重试。' }));
                    return true;
                default: return false;
            }
            return false;
        });
        notify();
        // 右键打开菜单前也覆盖单段翻译和其他窗口切回的情形。
        window.addEventListener('focus', notify);
        document.addEventListener('contextmenu', notify, true);

        // 在页面卸载时清理资源
        window.addEventListener('beforeunload', () => {
            // 取消所有待处理的翻译任务
            cancelAllTranslations();
        });
    }
})

// 注册所有手动翻译触发事件监听器
function setupManualTranslationTriggers() {
    const screen = { mouseX: 0, mouseY: 0, hotkeyPressed: false, otherKeyPressed: false, hasSlideTranslation: false };
    let mouseHotkeysPressed = new Set<string>();
    
    // 悬停快捷键的解析/按键追踪/匹配纯逻辑见 main/trigger.ts（parseHoverHotkey / eventMainKeyToken / isHoverMatch）

    // 1. 失去焦点时
    window.addEventListener('blur', () => {
        screen.hotkeyPressed = false;
        screen.otherKeyPressed = false;
        screen.hasSlideTranslation = false;
        mouseHotkeysPressed.clear();
    });

    // 2. 按下按键时
    window.addEventListener('keydown', event => {
        // 防止重复事件
        if (event.repeat || event.isComposing) return;
        if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input, textarea, select'))) return;
        
        // 在 Mac 上禁止 cmd 键参与快捷键
        const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform);
        if (isMac && event.metaKey) {
            return;
        }
        
        // 记录修饰键
        if (event.altKey) mouseHotkeysPressed.add('alt');
        if (event.ctrlKey) mouseHotkeysPressed.add('control');
        if (event.metaKey && !isMac) mouseHotkeysPressed.add('control'); // 非Mac系统上metaKey映射到control
        if (event.shiftKey) mouseHotkeysPressed.add('shift');
        
        // 处理普通主键（字母/功能键/特殊键，合并自原 keydown/keyup 两张 specialKeys 表）
        const mainKey = eventMainKeyToken(event);
        if (mainKey) mouseHotkeysPressed.add(mainKey);

        // 检查是否匹配鼠标悬浮快捷键
        if (isHoverMatch(mouseHotkeysPressed, parseHoverHotkey(config.hotkey, config.customHotkey))) {
            screen.hotkeyPressed = true;
            screen.otherKeyPressed = false;
        } else if (screen.hotkeyPressed) {
            screen.otherKeyPressed = true;
        }
    });

    // 3. 抬起按键时
    window.addEventListener('keyup', event => {
        // 清除主键状态（在检查前先清除，合并自原两张 specialKeys 表）
        const releasedMainKey = eventMainKeyToken(event);
        if (releasedMainKey) mouseHotkeysPressed.delete(releasedMainKey);
        
        // 清除修饰键状态
        if (!event.altKey) mouseHotkeysPressed.delete('alt');
        if (!event.ctrlKey) mouseHotkeysPressed.delete('control');

        if (!event.shiftKey) mouseHotkeysPressed.delete('shift');
        
        // 如果当前按键集合为空、之前激活过快捷键、且未按其他键、未滑动翻译，则触发悬停翻译
        if (screen.hotkeyPressed && mouseHotkeysPressed.size === 0 && !screen.otherKeyPressed && !screen.hasSlideTranslation) {
            // 检查插件是否开启
            handleTranslation(screen.mouseX, screen.mouseY);
        }
        
        // 如果所有按键都释放了，重置状态
        if (mouseHotkeysPressed.size === 0) {
            screen.hotkeyPressed = false;
            screen.otherKeyPressed = false;
            screen.hasSlideTranslation = false;
        }
    });

    let timer: number;
    let startPos = { x: 0, y: 0 }; // startPos 记录鼠标按下时的位置

    // 4. 鼠标移动时更新位置，取消超阈值长按，并根据 hotkeyPressed 决定是否触发翻译
    document.body.addEventListener('mousemove', event => {
        if (Math.abs(event.clientX - startPos.x) > 10 || Math.abs(event.clientY - startPos.y) > 10) {
            clearTimeout(timer);
        }
        screen.mouseX = event.clientX;
        screen.mouseY = event.clientY;
        if (screen.hotkeyPressed) {
            screen.hasSlideTranslation = true;
            handleTranslation(screen.mouseX, screen.mouseY, 50)
        }
    });

    // 5、手机端触摸事件，取中心点翻译
    document.body.addEventListener('touchstart', event => {
        let coordinate;
        switch (config.hotkey) {
            case constants.TwoFinger:
                coordinate = getCenterPoint(event.touches, 2);
                break;
            case constants.ThreeFinger:
                coordinate = getCenterPoint(event.touches, 3);
                break;
            case constants.FourFinger:
                coordinate = getCenterPoint(event.touches, 4);
                break;
            default:
                return
        }

        // 多指依次落下时，触点数达到设定值后才有中心坐标。
        if (coordinate) handleTranslation(coordinate.x, coordinate.y);
    });

    // 修饰键+点击翻译：按住 Alt/Option 点击文字，翻译其所在 DOM（捕获阶段先于页面默认行为，抑制链接跳转等）
    document.body.addEventListener('click', event => {
        if (config.hotkey !== constants.AltClick || !event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        handleTranslation(event.clientX, event.clientY);
    }, true);

    // 6、双击鼠标翻译事件
    document.body.addEventListener('dblclick', event => {
        if (config.hotkey == constants.DoubleClick) {
            // 通过双击事件获取鼠标位置
            let mouseX = event.clientX;
            let mouseY = event.clientY;
            // 调用 handleTranslation 函数进行翻译
            handleTranslation(mouseX, mouseY);
        }
    });

    // 7、长按鼠标翻译事件（长按事件时鼠标不能移动）
    document.body.addEventListener('mouseup', () => clearTimeout(timer));
    document.body.addEventListener('mousedown', event => {
        if (config.hotkey === constants.LongPress) {
            clearTimeout(timer); // 清除之前的计时器
            startPos.x = event.clientX; // 记录鼠标按下时的初始位置
            startPos.y = event.clientY;
            timer = setTimeout(() => {
                let mouseX = event.clientX;
                let mouseY = event.clientY;
                handleTranslation(mouseX, mouseY);
            }, 500) as unknown as number;
        }
    });

    // 8、鼠标中键翻译事件
    document.body.addEventListener('mousedown', event => {
        if (config.hotkey === constants.MiddleClick) {
            if (event.button === 1) {
                let mouseX = event.clientX;
                let mouseY = event.clientY;
                handleTranslation(mouseX, mouseY);
            }
        }
    });


    // 9、触屏设备双击/三击翻译事件
    let touchCount = 0;
    let touchTimer: any;
    document.body.addEventListener('touchstart', event => {
        // 检查是否为有效的热键配置，并且只处理单指触摸事件
        if (![constants.DoubleClickScreen, constants.TripleClickScreen].includes(config.hotkey)
            || event.touches.length !== 1) return;

        // 确定需要的点击次数
        const requiredTouches = config.hotkey === constants.DoubleClickScreen ? 2 : 3;

        touchCount++; // 记录触摸次数

        if (touchCount === 1) {
            // 如果是第一次触摸，设置定时器，500ms内没有达到所需的触摸次数则重置
            touchTimer = setTimeout(() => touchCount = 0, 500);
        } else if (touchCount === requiredTouches) {
            // 如果达到了所需的触摸次数，清除定时器并调用翻译处理函数
            clearTimeout(touchTimer);
            touchCount = 0;
            handleTranslation(event.touches[0].clientX, event.touches[0].clientY);
        }
    });
}
