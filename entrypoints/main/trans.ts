import { checkConfig } from "../config/check";
import { skipNode } from "./skip";
import { options } from "../config/option";
import { chromeEngineOf, servicesType } from "@/entrypoints/providers/registry";
import { insertFailedTip, insertLoadingSpinner } from "../ui/icon";
import { styles } from "@/entrypoints/utils/constant";
import {
    beautyHTML,
    collectTranslationTargets,
    getTranslationTargetSourceKey,
    getTranslationTargetSourceText,
    grabInlineActionTarget,
    grabTranslationTarget,
    isUntranslatedResult,
    insertTranslationNodeForTarget,
    LLMStandardHTML,
    resetTranslationTargetDom,
    SOURCE_KEY_ATTR,
    type TranslationTarget
} from "@/entrypoints/main/dom";
import { throttle } from "@/entrypoints/utils/common";
import { getMainDomain, getSiteRule } from "@/entrypoints/main/site-rules";
import { config } from "@/entrypoints/config/config";
import { TranslationCancelledError } from '@/entrypoints/translate/errors';
import { translateText, cancelAllTranslations, shouldSkipByLanguage } from '@/entrypoints/translate/translateApi';

let hoverTimer: any; // 鼠标悬停计时器
let generation = 0; // 还原后忽略上一轮的异步结果
let startedAt = -Infinity;
let originalNodes = new WeakMap<Element, Node[]>();
const textChanges = new Map<Text, { origin: string; translation: string }>();
export let originalContents = new Map(); // 保存原始内容
let isAutoTranslating = false; // 控制是否继续翻译新内容
let observer: IntersectionObserver | null = null; // 保存观察器实例
let mutationObserver: MutationObserver | null = null; // 保存 DOM 变化观察器实例
let observedTargetMap = new Map<Element, TranslationTarget[]>();
let observedHosts = new WeakSet<Element>();
let processedTargetSourceKeys = new WeakMap<Node, string>();
let xScrollHandler: (() => void) | null = null;
let xScanTimer: ReturnType<typeof setTimeout> | null = null;
let xRoutePollTimer: ReturnType<typeof setInterval> | null = null;
let xLastUrl = "";
let xShowMorePendingTargets = new WeakSet<Element>();
const pendingMutationRoots = new Set<Element>();
let mutationFlushHandle: number | ReturnType<typeof setTimeout> | null = null;
let mutationUsesRaf = false;

function isOwnTranslationElement(node: Node): boolean {
    if (!(node instanceof Element)) return false;
    const cls = node.classList;
    return cls.contains('bilingual-translate-loading')
        || cls.contains('bilingual-translate-bilingual-content')
        || cls.contains('bilingual-translate-retry-wrapper')
        || cls.contains('bilingual-translate-toast')
        || cls.contains('bilingual-input-tooltip');
}

function cancelMutationFlush() {
    if (mutationFlushHandle !== null) {
        if (mutationUsesRaf && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(mutationFlushHandle as number);
        } else {
            clearTimeout(mutationFlushHandle as ReturnType<typeof setTimeout>);
        }
        mutationFlushHandle = null;
    }
    pendingMutationRoots.clear();
}

function scheduleMutationFlush(session: number) {
    if (mutationFlushHandle !== null || pendingMutationRoots.size === 0) return;
    const flush = () => {
        mutationFlushHandle = null;
        if (!isAutoTranslating || session !== generation) {
            pendingMutationRoots.clear();
            return;
        }
        const roots = Array.from(pendingMutationRoots);
        pendingMutationRoots.clear();
        const rootSet = new Set(roots);
        for (const root of roots) {
            if (!root.isConnected) continue;
            // 丢弃已被本次批扫中其他祖先包含的子节点，避免重复扫描
            let parent = root.parentElement;
            let covered = false;
            while (parent) {
                if (rootSet.has(parent)) { covered = true; break; }
                parent = parent.parentElement;
            }
            if (!covered) scheduleTranslationTargetScan(root, 'mutation');
        }
    };
    if (typeof requestAnimationFrame === 'function') {
        mutationUsesRaf = true;
        mutationFlushHandle = requestAnimationFrame(flush);
    } else {
        mutationUsesRaf = false;
        mutationFlushHandle = setTimeout(flush, 16);
    }
}

// 使用自定义属性标记已翻译的节点
const TRANSLATED_ATTR = 'data-bt-translated';
const TRANSLATED_ID_ATTR = 'data-bt-node-id'; // 添加节点ID属性
const X_SHOW_MORE_WAIT_MS = 2000;
const X_SHOW_MORE_TEXTS = new Set(['show more', '显示更多', '查看更多']);
const X_SHOW_MORE_CANDIDATE_SELECTOR = 'button, [role="button"], a, [role="link"], span, div';
const X_SHOW_MORE_EXCLUDED_SELECTOR = [
    'aside',
    'header',
    'nav',
    '[role="group"]',
    '[data-testid^="tweetTextarea"]',
    '[data-testid="sidebarColumn"]',
    '[data-testid="User-Name"]',
    '[data-testid="UserName"]',
    '[data-testid="reply"]',
    '[data-testid="retweet"]',
    '[data-testid="like"]',
    '[data-testid="bookmark"]',
    '[data-testid="share"]',
    '[data-testid="caret"]',
].join(',');

let nodeIdCounter = 0; // 节点ID计数器

function rememberOriginal(node: Element) {
    const id = 'bt-node-' + nodeIdCounter++;
    node.setAttribute(TRANSLATED_ATTR, 'true');
    node.setAttribute(TRANSLATED_ID_ATTR, id);
    node.setAttribute('data-bt-single', '');
    originalContents.set(id, node.innerHTML);
    // 保留原节点及其事件，不用序列化后的 HTML 重建可交互的链接。
    originalNodes.set(node, Array.from(node.childNodes));
}

function restoreElement(node: Element) {
    const id = node.getAttribute(TRANSLATED_ID_ATTR);
    const nodes = originalNodes.get(node);
    if (nodes) node.replaceChildren(...nodes);
    else if (id && originalContents.has(id)) node.innerHTML = originalContents.get(id);
    if (id) originalContents.delete(id);
    originalNodes.delete(node);
    node.removeAttribute(TRANSLATED_ATTR);
    node.removeAttribute(TRANSLATED_ID_ATTR);
    node.removeAttribute(SOURCE_KEY_ATTR);
    node.removeAttribute('data-bt-single');
    node.classList.remove('bilingual-translate-bilingual', 'bilingual-translate-failure');
}

// 同步拆除本轮标记。迟到的请求、悬停定时器和展开回调不能影响下一轮。
export function restoreOriginalContent() {
    generation++;
    startedAt = -Infinity;
    clearTimeout(hoverTimer);
    cancelMutationFlush();
    cancelAllTranslations();
    stopXContinuousTranslation();
    observer?.disconnect();
    mutationObserver?.disconnect();
    observer = null;
    mutationObserver = null;
    isAutoTranslating = false;
    observedTargetMap.clear();
    observedHosts = new WeakSet<Element>();
    processedTargetSourceKeys = new WeakMap<Node, string>();
    xShowMorePendingTargets = new WeakSet<Element>();

    document.querySelectorAll('[data-bt-translated="true"], .bilingual-translate-bilingual, .bilingual-translate-failure').forEach(restoreElement);
    document.querySelectorAll('.bilingual-translate-bilingual-content, .bilingual-translate-loading, .bilingual-translate-retry-wrapper, style[data-bt-temp-style]').forEach(el => el.remove());
    for (const [node, change] of textChanges) {
        if (node.data === change.translation) node.data = change.origin;
    }
    textChanges.clear();
    originalContents.clear();
    originalNodes = new WeakMap();
    nodeIdCounter = 0;
}

export function pageResults() {
    return {
        active: isAutoTranslating,
        // 首轮 IntersectionObserver 在布局后才运行，避免瞬间闪出空状态。
        busy: performance.now() - startedAt < 300 || !!document.querySelector('.bilingual-translate-loading'),
        completed: document.querySelectorAll('.bilingual-translate-bilingual-content, [data-bt-single]').length + textChanges.size,
        failed: document.querySelectorAll('.bilingual-translate-retry-wrapper').length,
    };
}

// 当前页是否处于全文翻译态（常开/手动/全局自动统一信号），供 popup 按钮同步
export function isPageTranslated(): boolean {
    return isAutoTranslating;
}

// 自动翻译整个页面的功能
export function autoTranslateEnglishPage() {
    // 如果已经在翻译中，则返回
    if (isAutoTranslating) return;
    
    const isX = isXDomain();
    const session = generation;
    startedAt = performance.now();
    isAutoTranslating = true;

    // 创建观察器
    observer = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
            if (entry.isIntersecting && isAutoTranslating && session === generation) {
                const host = entry.target as Element;
                const targets = observedTargetMap.get(host) || [];
                targets.forEach(target => void processTranslationTarget(target));

                // 停止观察该节点
                observer.unobserve(host);
                observedHosts.delete(host);
                observedTargetMap.delete(host);
            }
        });
    }, {
        root: null,
        rootMargin: isX ? '800px' : '50px',
        threshold: 0.1 // 只要出现10%就开始翻译
    });

    // 开始观察所有目标
    if (isX) {
        scheduleXTranslationTargetScan('initial');
    } else {
        scheduleTranslationTargetScan(document.body, 'initial');
    }

    // 创建 MutationObserver 监听 DOM 变化
    mutationObserver = new MutationObserver((mutations) => {
        if (!isAutoTranslating || session !== generation) return;

        let shouldRescanX = false;
        mutations.forEach(mutation => {
            if (isX && (mutation.type === 'characterData' || mutation.type === 'attributes')) {
                shouldRescanX = true;
            }

            mutation.addedNodes.forEach(node => {
                if (node.nodeType === 1) { // 元素节点
                    if (isOwnTranslationElement(node)) return;
                    if (isX) {
                        shouldRescanX = true;
                        return;
                    }
                    pendingMutationRoots.add(node as Element);
                }
            });
        });

        if (pendingMutationRoots.size > 0) {
            scheduleMutationFlush(session);
        }
        if (shouldRescanX) {
            scheduleXTranslationScan('mutation');
        }
    });

    // 监听整个 body 的变化
    mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: isX,
        attributes: isX,
        attributeFilter: isX ? ['data-testid', 'lang'] : undefined
    });

    if (isX) {
        startXContinuousTranslation();
    }
}

export function scheduleTranslationTargetScan(rootNode: Node = document.body, _reason: string = 'manual') {
    if (!isAutoTranslating || !observer) return;
    observeTranslationTargets(collectTranslationTargets(rootNode));
}

function observeTranslationTargets(targets: TranslationTarget[]) {
    targets
        .filter(target => !isTargetProcessed(target))
        .forEach(target => {
            const hostTargets = observedTargetMap.get(target.host) || [];
            const keyNode = getTargetKeyNode(target);
            if (hostTargets.some(existing => getTargetKeyNode(existing) === keyNode)) return;
            hostTargets.push(target);
            observedTargetMap.set(target.host, hostTargets);

            if (!observedHosts.has(target.host)) {
                observer?.observe(target.host);
                observedHosts.add(target.host);
            }
        });
}

async function processTranslationTarget(target: TranslationTarget) {
    const session = generation;
    const prepared = await prepareXTranslationTarget(target);
    if (!prepared || session !== generation || !prepared.anchor.isConnected || isTargetProcessed(prepared)) return;
    void translateTarget(prepared, 'visible');
}

export async function prepareXTranslationTarget(target: TranslationTarget): Promise<TranslationTarget | false> {
    const tweetText = getXTweetTextElement(target);
    if (!tweetText) return target;

    const article = tweetText.closest('article');
    if (!(article instanceof HTMLElement)) return target;

    if (xShowMorePendingTargets.has(tweetText)) return false;

    const showMoreButton = findInlineXShowMoreButton(tweetText, article);
    if (!showMoreButton) return target;

    const oldSourceKey = getTranslationTargetSourceKey(target);
    const targetScope = getXTweetTextScope(tweetText, article);
    xShowMorePendingTargets.add(tweetText);

    try {
        showMoreButton.click();
        await waitForXExpandedTweet(article, oldSourceKey, targetScope);
        return findCurrentXTweetTextTarget(tweetText, targetScope, article) || target;
    } finally {
        xShowMorePendingTargets.delete(tweetText);
    }
}

export function findInlineXShowMoreButton(tweetTextEl: HTMLElement, article: Element): HTMLElement | null {
    const seenClickTargets = new Set<HTMLElement>();
    const candidates = Array.from(article.querySelectorAll<HTMLElement>(X_SHOW_MORE_CANDIDATE_SELECTOR));

    for (const candidate of candidates) {
        if (!isAllowedXShowMoreText(candidate.textContent || '')) continue;
        if (!isVisibleXShowMoreCandidate(candidate)) continue;

        const clickTarget = getXShowMoreClickTarget(candidate, article);
        if (!clickTarget || seenClickTargets.has(clickTarget)) continue;
        seenClickTargets.add(clickTarget);

        if (!isInlineXShowMoreCandidate(clickTarget, tweetTextEl, article)) continue;
        if (isNavigatingXShowMoreLink(clickTarget)) continue;

        return clickTarget;
    }

    return null;
}

export function waitForXExpandedTweet(article: Element, oldSourceKey: string, scope: Element = article): Promise<void> {
    return new Promise(resolve => {
        let settled = false;
        let observer: MutationObserver | null = null;
        let timeout: ReturnType<typeof setTimeout> | null = null;

        const finish = () => {
            if (settled) return;
            settled = true;
            observer?.disconnect();
            if (timeout) clearTimeout(timeout);
            resolve();
        };

        const checkExpanded = () => {
            const currentTarget = findFirstXTweetTextTarget(scope) || findFirstXTweetTextTarget(article);
            if (!currentTarget || currentTarget.kind !== 'element') return;

            const currentSourceKey = getTranslationTargetSourceKey(currentTarget);
            if (currentSourceKey && currentSourceKey !== oldSourceKey) {
                finish();
                return;
            }

            if (!findInlineXShowMoreButton(currentTarget.element as HTMLElement, article)) {
                finish();
            }
        };

        observer = new MutationObserver(checkExpanded);
        observer.observe(article, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['data-testid', 'lang', 'href', 'aria-expanded']
        });

        timeout = setTimeout(finish, X_SHOW_MORE_WAIT_MS);
        setTimeout(checkExpanded, 0);
    });
}

function getXTweetTextElement(target: TranslationTarget): HTMLElement | null {
    if (!isXDomain() || target.kind !== 'element' || !(target.element instanceof HTMLElement)) return null;
    if (!target.element.matches('[data-testid="tweetText"]')) return null;
    return target.element;
}

function getXTweetTextScope(tweetText: HTMLElement, article: HTMLElement): Element {
    const quotedScope = tweetText.closest('[role="link"][aria-label*="Quoted"], [role="link"][aria-label*="quoted"], [role="link"][aria-label*="引用"]');
    if (quotedScope instanceof HTMLElement && article.contains(quotedScope)) return quotedScope;
    return article;
}

function findCurrentXTweetTextTarget(originalTweetText: HTMLElement, scope: Element, article: Element): TranslationTarget | false {
    if (originalTweetText.isConnected) {
        const sameNodeTarget = collectTranslationTargets(scope)
            .find(target => target.kind === 'element' && target.element === originalTweetText);
        if (sameNodeTarget) return sameNodeTarget;
    }

    return findFirstXTweetTextTarget(scope) || findFirstXTweetTextTarget(article) || false;
}

function findFirstXTweetTextTarget(root: Element): TranslationTarget | false {
    return collectTranslationTargets(root)
        .find(target => target.kind === 'element' && target.element.matches('[data-testid="tweetText"]')) || false;
}

function isAllowedXShowMoreText(text: string): boolean {
    return X_SHOW_MORE_TEXTS.has(normalizeXShowMoreText(text));
}

function normalizeXShowMoreText(text: string): string {
    return text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\p{P}\p{S}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getXShowMoreClickTarget(candidate: HTMLElement, article: Element): HTMLElement | null {
    const clickable = candidate.closest<HTMLElement>('button, [role="button"], a[href], a[role="link"]');
    if (clickable && article.contains(clickable)) return clickable;
    return candidate;
}

function isInlineXShowMoreCandidate(candidate: HTMLElement, tweetTextEl: HTMLElement, article: Element): boolean {
    if (!article.contains(candidate)) return false;
    if (candidate.closest(X_SHOW_MORE_EXCLUDED_SELECTOR)) return false;
    if (tweetTextEl.contains(candidate)) return true;

    const textContainer = tweetTextEl.parentElement;
    if (!textContainer || !textContainer.contains(candidate)) return false;

    return Boolean(tweetTextEl.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function isNavigatingXShowMoreLink(candidate: HTMLElement): boolean {
    const link = candidate.closest<HTMLAnchorElement>('a[href]');
    if (!link) return false;

    const href = link.getAttribute('href');
    if (!href || href.startsWith('#')) return false;

    const targetUrl = new URL(href, location.href);
    const currentUrl = new URL(location.href);
    if (targetUrl.origin !== currentUrl.origin) return true;

    const isStatusLink = /\/status\/\d+/.test(targetUrl.pathname);
    return isStatusLink && targetUrl.pathname !== currentUrl.pathname;
}

function isVisibleXShowMoreCandidate(candidate: HTMLElement): boolean {
    if (candidate.hidden || candidate.getAttribute('aria-hidden') === 'true') return false;

    let current: HTMLElement | null = candidate;
    while (current && current !== document.body) {
        const style = window.getComputedStyle(current);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        current = current.parentElement;
    }

    return true;
}

function isTargetProcessed(target: TranslationTarget): boolean {
    const sourceKey = getTranslationTargetSourceKey(target);

    if (target.kind === 'element') {
        const currentSourceKey = target.element.getAttribute(SOURCE_KEY_ATTR);
        if (target.element.hasAttribute(TRANSLATED_ATTR) && currentSourceKey === sourceKey) return true;
        if (currentSourceKey && currentSourceKey !== sourceKey) {
            resetTranslatedTarget(target);
            return false;
        }
        if (target.element.hasAttribute(TRANSLATED_ATTR)) return true;
    }

    const processedSourceKey = processedTargetSourceKeys.get(getTargetKeyNode(target));
    if (processedSourceKey === sourceKey) return true;
    if (processedSourceKey && processedSourceKey !== sourceKey) {
        resetTranslatedTarget(target);
    }
    return false;
}

function getTargetKeyNode(target: TranslationTarget): Node {
    return target.kind === 'element' ? target.element : target.nodes[0];
}

function markTargetProcessing(target: TranslationTarget, sourceKey: string) {
    processedTargetSourceKeys.set(getTargetKeyNode(target), sourceKey);
}

function resetTranslatedTarget(target: TranslationTarget) {
    const keyNode = getTargetKeyNode(target);
    const oldSourceKey = processedTargetSourceKeys.get(keyNode);

    if (target.kind === 'element') {
        const oldNodeId = target.element.getAttribute(TRANSLATED_ID_ATTR);
        if (oldNodeId) originalContents.delete(oldNodeId);
    }

    resetTranslationTargetDom(target, oldSourceKey);
    processedTargetSourceKeys.delete(keyNode);
}

function isXDomain(): boolean {
    return getMainDomain(location.href) === 'x.com';
}

function scheduleXTranslationTargetScan(reason: string) {
    getXScanRoots().forEach(root => scheduleTranslationTargetScan(root, reason));
}

export function getXScanRoots(): Element[] {
    const roots = new Set<Element>();
    const addRoot = (node: Element | null | undefined) => {
        if (node) roots.add(node);
    };

    addRoot(document.querySelector('main[role="main"]'));
    addRoot(document.querySelector('[data-testid="primaryColumn"]'));

    document.querySelectorAll('[role="dialog"], [aria-label^="Timeline:"]').forEach(root => {
        addRoot(root);
    });

    document.querySelectorAll('article').forEach(article => {
        addRoot(
            article.closest('[aria-label^="Timeline:"], [role="dialog"], [data-testid="primaryColumn"], main[role="main"]') ||
            article.parentElement
        );
    });

    if (isXPhotoRoute()) {
        addRoot(document.body);
    }

    if (!roots.size) roots.add(document.body);

    return Array.from(roots);
}

function isXPhotoRoute(): boolean {
    return /\/status\/\d+\/photo\/\d+/.test(location.pathname);
}

function startXContinuousTranslation() {
    stopXContinuousTranslation();
    xLastUrl = location.href;
    xScrollHandler = () => scheduleXTranslationScan('scroll');
    window.addEventListener('scroll', xScrollHandler, { capture: true, passive: true });
    xRoutePollTimer = setInterval(() => {
        if (xLastUrl === location.href) return;
        xLastUrl = location.href;
        scheduleXTranslationScan('route');
    }, 1000);
    scheduleXTranslationScan('start');
}

function stopXContinuousTranslation() {
    if (xScrollHandler) {
        window.removeEventListener('scroll', xScrollHandler, { capture: true });
        xScrollHandler = null;
    }
    if (xScanTimer) {
        clearTimeout(xScanTimer);
        xScanTimer = null;
    }
    if (xRoutePollTimer) {
        clearInterval(xRoutePollTimer);
        xRoutePollTimer = null;
    }
}

function scheduleXTranslationScan(reason: string) {
    if (!isAutoTranslating) return;
    if (xScanTimer) clearTimeout(xScanTimer);
    xScanTimer = setTimeout(() => {
        xScanTimer = null;
        scheduleXTranslationTargetScan(reason);
    }, 250);
}

// 处理鼠标悬停翻译的主函数
export function handleTranslation(mouseX: number, mouseY: number, delayTime = 0) {
    const session = generation;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(async () => {
        const point = document.elementFromPoint(mouseX, mouseY);
        if (point?.closest('.bilingual-translate-retry-wrapper, .bilingual-input-tooltip, .bilingual-translate-toast')) return;
        const previous = point?.closest('.bilingual-translate-bilingual, [data-bt-single]');
        if (previous) {
            if (!delayTime) {
                previous.querySelectorAll('.bilingual-translate-bilingual-content').forEach(el => el.remove());
                restoreElement(previous);
                processedTargetSourceKeys.delete(previous);
            }
            return;
        }
        if (!await checkConfig() || session !== generation) return;
        const target = grabTranslationTarget(point);
        if (!target) {
            const inlineTarget = grabInlineActionTarget(point);
            if (inlineTarget && !skipNode(inlineTarget)) handleBtnTranslation(inlineTarget);
            return;
        }
        if (skipNode(target.host)) return;
        if (target.kind === 'node-group' && isTargetProcessed(target)) {
            if (!delayTime) resetTranslatedTarget(target);
            return;
        }
        void translateTarget(target);
    }, delayTime);
}

// 点击、悬停、全文和重试共用一个提交点。只在请求仍属于该段原文时回填。
async function translateTarget(target: TranslationTarget, priority: 'interactive' | 'visible' = 'interactive') {
    const node = target.host as HTMLElement;
    const single = config.display === styles.singleTranslation;
    const key = getTranslationTargetSourceKey(target);
    markTargetProcessing(target, key);
    if ((single && target.kind !== 'element') || shouldSkipByLanguage(key)) return;

    const session = generation;
    const ai = servicesType.isAI(config.service) || (servicesType.isNativeAI(config.service) && chromeEngineOf(config.service) === 'prompt');
    const origin = single ? (ai ? LLMStandardHTML(node) : node.innerHTML) : getTranslationTargetSourceText(target);
    const anchor = target.kind === 'node-group' ? target.anchor : undefined;
    const spinner = insertLoadingSpinner(node, anchor);
    const current = () => session === generation && target.anchor.isConnected && spinner.isConnected
        && getTranslationTargetSourceKey(target) === key;
    try {
        const result = await translateText(origin, '', { skipLanguageCheck: true, priority });
        if (!current() || isUntranslatedResult(origin, result)) return;
        spinner.remove();
        if (single) {
            const text = beautyHTML(result);
            if (isUntranslatedResult(origin, text)) return;
            rememberOriginal(node);
            const replace = getSiteRule()?.replace;
            if (replace) {
                const shell = node.cloneNode(false) as HTMLElement;
                shell.innerHTML = text;
                node.replaceChildren(...Array.from(node.childNodes, child => child.cloneNode(true)));
                replace(node, shell.outerHTML);
            } else node.innerHTML = text;
            node.setAttribute(SOURCE_KEY_ATTR, getTranslationTargetSourceKey(target));
        } else {
            const content = createBilingualContentNode(result);
            content.setAttribute(SOURCE_KEY_ATTR, key);
            insertTranslationNodeForTarget(target, content);
            if (target.kind === 'element') {
                node.setAttribute(TRANSLATED_ATTR, 'true');
                node.setAttribute(SOURCE_KEY_ATTR, key);
            }
        }
    } catch (error) {
        if (!current() || error instanceof TranslationCancelledError) return;
        insertFailedTip(node, String(error), async () => {
            if (await checkConfig() && session === generation && target.anchor.isConnected) void translateTarget(target);
        }, anchor);
    } finally {
        spinner.remove();
    }
}

// 混排容器的首行只替换该文本节点，保留其他控件及页面自己的编辑。
export const handleBtnTranslation = throttle(async (node: HTMLElement | Text) => {
    if (node instanceof Text && textChanges.has(node)) {
        const saved = textChanges.get(node)!;
        if (node.data === saved.translation) node.data = saved.origin;
        textChanges.delete(node);
        return;
    }
    const origin = node instanceof Text ? node.data : node.innerText;
    const session = generation;
    try {
        const text = await translateText(origin, '', { priority: 'interactive' });
        if (session !== generation || !node.isConnected || isUntranslatedResult(origin, text)) return;
        if (node instanceof Text) {
            if (node.data !== origin) return;
            textChanges.set(node, { origin, translation: text });
            node.data = text;
        } else if (node.innerText === origin) {
            rememberOriginal(node);
            node.innerText = text;
        }
    } catch (error) {
        if (!(error instanceof TranslationCancelledError)) console.warn('局部翻译失败');
    }
}, 250);

// config.style 对应的展示样式 class（无样式/未匹配则 undefined）
function styleClassOf(styleValue: number | string): string | undefined {
    return options.styles.find(s => s.value === styleValue)?.class;
}

// 所有可能的展示样式 class，动态切换时先清除旧类
const ALL_DISPLAY_CLASSES: string[] = options.styles
    .map(s => s.class)
    .filter((c): c is string => typeof c === "string");

export function createBilingualContentNode(text: string): HTMLElement {
    const newNode = document.createElement("span");
    newNode.classList.add("bilingual-translate-bilingual-content");
    newNode.lang = config.to || "";
    newNode.translate = false;

    const textNode = document.createElement("span");
    textNode.classList.add("bilingual-translate-bilingual-text");

    const cls = styleClassOf(config.style);
    if (cls) textNode.classList.add(cls);

    textNode.append(text);
    newNode.append(textNode);
    return newNode;
}

// 动态切换译文样式：把页面上已有译文节点换成指定样式，无需重译
export function restyleTranslations(styleValue: number | string): void {
    const cls = styleClassOf(styleValue);
    document.querySelectorAll<HTMLElement>(".bilingual-translate-bilingual-text").forEach(el => {
        el.classList.remove(...ALL_DISPLAY_CLASSES);
        if (cls) el.classList.add(cls);
    });
}
