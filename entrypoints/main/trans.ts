import { checkConfig } from "../config/check";
import { skipNode } from "./skip";
import { options } from "../config/option";
import { applyTranslation, captureSegment, isText, plainTranslation, splitSegment, stillCurrent, TRANSLATION_UI_SELECTOR } from './segments';
import { insertFailedTip, insertLoadingSpinner } from "../ui/icon";
import { styles } from "@/entrypoints/utils/constant";
import {
    collectTranslationTargets,
    resolveArticleBlock,
    getTranslationTargetSourceKey,
    grabInlineActionTarget,
    grabTranslationTarget,
    isUntranslatedResult,
    insertTranslationNodeForTarget,
    resetTranslationTargetDom,
    SOURCE_KEY_ATTR,
    type TranslationTarget
} from "@/entrypoints/main/dom";
import { throttle } from "@/entrypoints/utils/common";
import { getSiteRule, selectorList } from './site-rules';
import { getXPostLanguage, getXScanRoots, isXDomain, prepareXTranslationTarget, watchXRoute } from './site-rules/x-timeline';
import { config } from "@/entrypoints/config/config";
import { TranslationCancelledError } from '@/entrypoints/translate/errors';
import { translateText, cancelAllTranslations, shouldSkipByLanguage } from '@/entrypoints/translate/translateApi';
import type { RequestBatchOrder } from '@/entrypoints/utils/messages';
import { translateWithProtectedUrls } from '../translate/urls';
import { hasLetter } from '../utils/lang-detect';

let hoverTimer: any; // 鼠标悬停计时器
let generation = 0; // 还原后忽略上一轮的异步结果
let scrollBatchSeq = 0; // 视口进入批次号，越大表示最近进入
let startedAt = -Infinity;
const singleEdits = new Map<Node, () => void>();
let isAutoTranslating = false; // 控制是否继续翻译新内容
let observer: IntersectionObserver | null = null; // 保存观察器实例
let mutationObserver: MutationObserver | null = null; // 保存 DOM 变化观察器实例
type Tracked = {
    target: TranslationTarget;
    key: string;
    controller: AbortController;
    reprioritize?: (priority: 'visible' | 'prefetch', batchOrder: RequestBatchOrder) => void;
};
let observed = new WeakMap<Element, TranslationTarget[]>();
let tracked = new WeakMap<Element, Map<Node, Tracked>>();
const pendingScrollHosts = new Set<Element>();
let stopRouteWatch: (() => void) | undefined;
const dirtyHosts = new Set<Element>();
const pendingMutationRoots = new Set<Element>();
let mutationFlushHandle: number | ReturnType<typeof setTimeout> | null = null;
let mutationUsesRaf = false;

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
    dirtyHosts.clear();
}

function scheduleMutationFlush(session: number) {
    if (mutationFlushHandle !== null || pendingMutationRoots.size === 0) return;
    const flush = () => {
        mutationFlushHandle = null;
        if (!isAutoTranslating || session !== generation) {
            pendingMutationRoots.clear();
            return;
        }
        for (const host of dirtyHosts) forget(host);
        dirtyHosts.clear();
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
            if (!covered) scheduleTranslationTargetScan(root);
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
let nodeIdCounter = 0; // 节点ID计数器

function undoSingle(key: Node) {
    const undo = singleEdits.get(key);
    if (undo) writeSingle(undo);
    singleEdits.delete(key);
}

function restoreElement(node: Element) {
    undoSingle(node);
    node.removeAttribute(TRANSLATED_ATTR);
    node.removeAttribute(TRANSLATED_ID_ATTR);
    node.removeAttribute(SOURCE_KEY_ATTR);
    node.removeAttribute('data-bt-single');
    node.classList.remove('bilingual-translate-bilingual', 'bilingual-translate-failure', 'bt-expand', 'bt-expand-parents');
}

// 同步拆除本轮标记。迟到的请求、悬停定时器和展开回调不能影响下一轮。
export function restoreOriginalContent() {
    generation++;
    startedAt = -Infinity;
    clearTimeout(hoverTimer);
    cancelMutationFlush();
    cancelAllTranslations();
    stopRouteWatch?.();
    stopRouteWatch = undefined;
    observer?.disconnect();
    mutationObserver?.disconnect();
    observer = null;
    mutationObserver = null;
    isAutoTranslating = false;
    scrollBatchSeq = 0;
    pendingScrollHosts.clear();
    observed = new WeakMap();
    tracked = new WeakMap();

    document.querySelectorAll('[data-bt-translated="true"], .bilingual-translate-bilingual, .bilingual-translate-failure').forEach(restoreElement);
    document.querySelectorAll('.bilingual-translate-bilingual-content, .bilingual-translate-loading, .bilingual-translate-retry-wrapper, style[data-bt-temp-style]').forEach(el => el.remove());
    for (const undo of singleEdits.values()) undo();
    singleEdits.clear();
    nodeIdCounter = 0;
}

export function pageResults() {
    return {
        active: isAutoTranslating,
        // 首轮 IntersectionObserver 在布局后才运行，避免瞬间闪出空状态。
        busy: performance.now() - startedAt < 300 || !!document.querySelector('.bilingual-translate-loading'),
        completed: document.querySelectorAll('.bilingual-translate-bilingual-content').length + singleEdits.size,
        failed: document.querySelectorAll('.bilingual-translate-retry-wrapper').length,
    };
}

// 当前页是否处于全文翻译态（常开/手动/全局自动统一信号），供 popup 按钮同步
export function isPageTranslated(): boolean {
    return isAutoTranslating;
}

// 每个块只登记一次。空数组表示正文将在首次可见时提取。
function observe(host: Element, target?: TranslationTarget) {
    if (!observer || !host.isConnected) return;
    let list = observed.get(host);
    if (!list) {
        observed.set(host, list = []);
        observer.observe(host);
    }
    if (target && !list.some(item => getTargetKeyNode(item) === getTargetKeyNode(target))) list.push(target);
}

function forget(host: Element) {
    if (observed.delete(host)) observer?.unobserve(host);
    const entries = tracked.get(host);
    if (entries) for (const { target } of entries.values()) resetTranslatedTarget(target);
}

function releaseSubtree(element: Element) {
    forget(element);
    for (const descendant of element.querySelectorAll('*')) forget(descendant);
}

function invalidate(host: Element) {
    if (dirtyHosts.has(host)) return;
    dirtyHosts.add(host);
    tracked.get(host)?.forEach(entry => entry.controller.abort());
    pendingMutationRoots.add(host);
}

function handleMutations(records: MutationRecord[]) {
    if (!isAutoTranslating) return;
    for (const record of records) {
        const element = record.target instanceof Element ? record.target : record.target.parentElement;
        if (!element?.isConnected || element.closest(TRANSLATION_UI_SELECTOR)) continue;
        const changed = [...record.addedNodes, ...record.removedNodes].filter(node =>
            !(node instanceof Element && node.matches(TRANSLATION_UI_SELECTOR)));
        if (record.type === 'childList' && !changed.length) continue;
        for (const node of record.removedNodes) {
            if (node instanceof Element && !node.isConnected) releaseSubtree(node);
        }
        let host: Element | null = element;
        while (host && !tracked.has(host) && !observed.has(host)) host = host.parentElement;
        if (host) {
            invalidate(host);
            continue;
        }
        if (record.type === 'attributes') {
            // 隐藏、可编辑或站点角色切换可能使整个子树失效。
            releaseSubtree(element);
            pendingMutationRoots.add(element);
        } else if (record.type === 'characterData' || changed.some(isText)) {
            const selector = selectorList(getSiteRule()?.selector)[0] || 'p,h1,h2,h3,h4,h5,h6,li,dd,blockquote,figcaption';
            const block = element.closest(selector);
            if (block) pendingMutationRoots.add(block);
            else if (element !== document.body) pendingMutationRoots.add(element);
            else for (const node of record.addedNodes) if (node instanceof Element) pendingMutationRoots.add(node);
        } else {
            for (const node of record.addedNodes) if (node instanceof Element) pendingMutationRoots.add(node);
        }
    }
    scheduleMutationFlush(generation);
}

// 自己的同步文本写入不应触发二次翻译。先处理此前积压的宿主变更，只取走本次写入的记录。
function writeSingle<T>(write: () => T): T {
    const pending = mutationObserver?.takeRecords();
    if (pending?.length) handleMutations(pending);
    try { return write(); }
    finally { mutationObserver?.takeRecords(); }
}

function viewportHeight(): number {
    return window.innerHeight || document.documentElement?.clientHeight || 0;
}

function isZeroRect(rect: { top: number; bottom: number; width: number; height: number }): boolean {
    return rect.top === 0 && rect.bottom === 0 && rect.width === 0 && rect.height === 0;
}

function isRectInViewport(rect: { top: number; bottom: number; width: number; height: number }, vh: number): boolean {
    if (vh <= 0 || isZeroRect(rect)) return true;
    return rect.bottom > 0 && rect.top < vh;
}

function compareHostOrder(
    a: { host: Element; rect: { top: number } },
    b: { host: Element; rect: { top: number } },
): number {
    const topDiff = a.rect.top - b.rect.top;
    if (Math.abs(topDiff) > 1) return topDiff;
    const pos = a.host.compareDocumentPosition(b.host);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
}

function prunePendingScrollHost(host: Element) {
    const entries = tracked.get(host);
    if (!entries) {
        pendingScrollHosts.delete(host);
        return;
    }
    for (const entry of entries.values()) {
        if (entry.reprioritize) return;
    }
    pendingScrollHosts.delete(host);
}

export function autoTranslateEnglishPage() {
    if (isAutoTranslating) return;
    const isX = isXDomain();
    const session = generation;
    startedAt = performance.now();
    isAutoTranslating = true;
    observer = new IntersectionObserver((entries, io) => {
        if (!isAutoTranslating || session !== generation) return;
        const incoming: Array<{ host: Element; targets: TranslationTarget[]; rect: { top: number; bottom: number; width: number; height: number } }> = [];
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const host = entry.target;
            const targets = observed.get(host);
            if (!targets) continue;
            io.unobserve(host);
            observed.delete(host);
            if (!host.isConnected || dirtyHosts.has(host)) continue;
            const rect = entry.boundingClientRect ?? host.getBoundingClientRect();
            incoming.push({ host, targets, rect });
        }
        if (!incoming.length) return;

        const vh = viewportHeight();
        const batch = ++scrollBatchSeq;
        type ScrollCandidate =
            | { kind: 'new'; host: Element; targets: TranslationTarget[]; rect: { top: number; bottom: number; width: number; height: number } }
            | { kind: 'pending'; host: Element; rect: { top: number; bottom: number; width: number; height: number } };
        const visibleList: ScrollCandidate[] = [];
        const prefetchList: Array<{ host: Element; targets: TranslationTarget[]; rect: { top: number; bottom: number; width: number; height: number } }> = [];

        for (const item of incoming) {
            if (isRectInViewport(item.rect, vh)) visibleList.push({ kind: 'new', ...item });
            else prefetchList.push(item);
        }

        // 已预取但仍在排队的段落若现已滚入视口，随本批次提权为 visible
        for (const host of Array.from(pendingScrollHosts)) {
            if (!host.isConnected || dirtyHosts.has(host)) {
                pendingScrollHosts.delete(host);
                continue;
            }
            const entriesMap = tracked.get(host);
            if (!entriesMap) {
                pendingScrollHosts.delete(host);
                continue;
            }
            const rect = host.getBoundingClientRect();
            if (!isZeroRect(rect) && rect.bottom > 0 && rect.top < vh) {
                visibleList.push({ kind: 'pending', host, rect });
            }
        }

        visibleList.sort(compareHostOrder);
        prefetchList.sort(compareHostOrder);

        let visibleIndex = 0;
        for (const item of visibleList) {
            if (item.kind === 'pending') {
                const entriesMap = tracked.get(item.host);
                if (!entriesMap) continue;
                for (const entry of entriesMap.values()) {
                    entry.reprioritize?.('visible', { batch, index: visibleIndex++ });
                }
            } else {
                const targets = item.targets.length ? item.targets : resolveArticleBlock(item.host);
                for (const target of targets) void processTranslationTarget(target, 'visible', { batch, index: visibleIndex++ });
            }
        }

        let prefetchIndex = 0;
        for (const item of prefetchList) {
            const targets = item.targets.length ? item.targets : resolveArticleBlock(item.host);
            for (const target of targets) void processTranslationTarget(target, 'prefetch', { batch, index: prefetchIndex++ });
        }
    }, { rootMargin: isX ? '800px 0px 100% 0px' : '50px 0px 100% 0px', threshold: 0.1 });

    const scan = () => {
        for (const root of isX ? getXScanRoots() : [document.body]) scheduleTranslationTargetScan(root);
    };
    scan();
    if (isX) stopRouteWatch = watchXRoute(scan);
    mutationObserver = new MutationObserver(records => {
        if (session === generation) handleMutations(records);
    });
    mutationObserver.observe(document.body, {
        childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['hidden', 'aria-hidden', 'contenteditable', 'translate',
            ...(isX ? ['data-testid', 'lang', 'data-article-part', 'data-article-body-html'] : [])],
    });
}

function scheduleTranslationTargetScan(root: Element) {
    if (!isAutoTranslating || !observer) return;
    const targets = collectTranslationTargets(root, host => observe(host));
    for (const target of targets) if (!isTargetProcessed(target)) observe(target.host, target);
}

async function processTranslationTarget(
    target: TranslationTarget,
    priority: 'visible' | 'prefetch' = 'visible',
    batchOrder?: RequestBatchOrder,
) {
    const session = generation;
    const prepared = isXDomain() ? await prepareXTranslationTarget(target) : target;
    if (!prepared || session !== generation || !prepared.anchor.isConnected || isTargetProcessed(prepared)) return;
    void translateTarget(prepared, priority, false, batchOrder);
}

function isTargetProcessed(target: TranslationTarget): boolean {
    const item = tracked.get(target.host)?.get(getTargetKeyNode(target));
    if (!item) return false;
    if (item.key === getTranslationTargetSourceKey(target)) return true;
    resetTranslatedTarget(item.target);
    return false;
}

function getTargetKeyNode(target: TranslationTarget): Node {
    return target.kind === 'element' ? target.element : target.nodes[0];
}

function markTargetProcessing(target: TranslationTarget, key: string): Tracked {
    let entries = tracked.get(target.host);
    if (!entries) tracked.set(target.host, entries = new Map());
    const node = getTargetKeyNode(target);
    const prev = entries.get(node);
    if (prev) {
        prev.reprioritize = undefined;
        prev.controller.abort();
    }
    const entry: Tracked = { target, key, controller: new AbortController() };
    entries.set(node, entry);
    return entry;
}

function resetTranslatedTarget(target: TranslationTarget) {
    const node = getTargetKeyNode(target);
    const entries = tracked.get(target.host);
    const entry = entries?.get(node);
    if (entry) entry.reprioritize = undefined;
    entry?.controller.abort();
    entries?.delete(node);
    if (!entries?.size) {
        tracked.delete(target.host);
        pendingScrollHosts.delete(target.host);
    } else {
        prunePendingScrollHost(target.host);
    }
    undoSingle(node);
    if (target.kind === 'element') target.element.removeAttribute('data-bt-single');
    resetTranslationTargetDom(target, entry?.key);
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
                tracked.delete(previous);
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
async function translateTarget(
    target: TranslationTarget,
    priority: 'interactive' | 'visible' | 'prefetch' = 'interactive',
    forceSingle = false,
    batchOrder?: RequestBatchOrder,
) {
    const node = target.host as HTMLElement;
    const single = forceSingle || config.display === styles.singleTranslation;
    const segment = captureSegment(target);
    const key = getTranslationTargetSourceKey(target);
    const entry = markTargetProcessing(target, key);
    const signal = entry.controller.signal;
    const sourceLanguage = getXPostLanguage(node);
    if (!segment.source || shouldSkipByLanguage(segment.source, sourceLanguage)) return;

    const session = generation;
    const anchor = target.kind === 'node-group' ? target.anchor : undefined;
    const spinner = insertLoadingSpinner(node, anchor);
    const current = () => session === generation && !signal.aborted && spinner.isConnected && stillCurrent(target, segment);
    const clearHandle = () => {
        entry.reprioritize = undefined;
        prunePendingScrollHost(target.host);
    };
    const onScheduleHandle = priority === 'interactive'
        ? undefined
        : (update: (nextPriority: 'interactive' | 'current' | 'visible' | 'prefetch', nextBatchOrder?: RequestBatchOrder) => void) => {
            entry.reprioritize = (nextPriority, nextBatchOrder) => update(nextPriority, nextBatchOrder);
            pendingScrollHosts.add(target.host);
        };
    try {
        let started = false;
        const result = await translateWithProtectedUrls(segment.text, async masked => {
            let output = '';
            for (const part of splitSegment(masked)) {
                const text = part.trim();
                if (!hasLetter(text)) { output += part; continue; }
                if (started && !current()) throw new TranslationCancelledError();
                started = true;
                const translated = await translateText(text, '', {
                    skipLanguageCheck: true,
                    sourceLanguage,
                    priority,
                    batchOrder,
                    onScheduleHandle,
                    signal,
                });
                output += part.replace(text, () => translated);
            }
            return output;
        });
        if (!current() || isUntranslatedResult(segment.text, result)) return;
        spinner.remove();
        const plain = plainTranslation(segment, result);
        if (!plain) return;
        const undo = single && writeSingle(() => applyTranslation(segment, result));
        if (undo) {
            singleEdits.set(getTargetKeyNode(target), undo);
            entry.key = getTranslationTargetSourceKey(target);
            if (target.kind === 'element') {
                node.setAttribute(TRANSLATED_ATTR, 'true');
                node.setAttribute(TRANSLATED_ID_ATTR, 'bt-node-' + nodeIdCounter++);
                node.setAttribute('data-bt-single', '');
                node.setAttribute(SOURCE_KEY_ATTR, entry.key);
            }
        } else {
            // 丢号、错配和 HTML 响应只作纯文本对照，保留原段和交互。
            const content = createBilingualContentNode(plain);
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
            if (await checkConfig() && session === generation && target.anchor.isConnected) void translateTarget(target, 'interactive', forceSingle);
        }, anchor);
    } finally {
        clearHandle();
        spinner.remove();
    }
}

// 混排首行和按钮也复用正文的提取、校验与撤销逻辑。
export const handleBtnTranslation = throttle((node: HTMLElement | Text) => {
    if (!node.isConnected || !node.parentElement) return;
    if (singleEdits.has(node)) {
        undoSingle(node);
        tracked.get(node.parentElement)?.delete(node);
        return;
    }
    const target: TranslationTarget = isText(node)
        ? { kind: 'node-group', host: node.parentElement, anchor: node, nodes: [node] }
        : { kind: 'element', host: node, element: node, anchor: node, nodes: [node] };
    void translateTarget(target, 'interactive', true);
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
