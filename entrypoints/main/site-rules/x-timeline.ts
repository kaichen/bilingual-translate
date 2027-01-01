import { collectTranslationTargets, getTranslationTargetSourceKey, type TranslationTarget } from '../dom';
import { options } from '../../config/option';
import { resolvePageLanguage } from '../../utils/common';
import { getMainDomain } from './index';

let xShowMorePendingTargets = new WeakSet<Element>();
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

export function isXDomain(): boolean {
    return getMainDomain(location.href) === 'x.com';
}

// X 在每条帖子上单独标注语言。只取正文自身的 lang，避免继承界面语言。
export function getXPostLanguage(node: HTMLElement): string | undefined {
    if (!node.lang || !isXDomain() || !node.closest('article')) return;
    const language = resolvePageLanguage('', node.lang);
    return options.to.some(option => option.value === language) ? language : undefined;
}

export function getXScanRoots(): Element[] {
    const roots = new Set<Element>();
    const addRoot = (node: Element | null | undefined) => {
        if (node) roots.add(node);
    };

    addRoot(document.querySelector('main'));
    addRoot(document.querySelector('[data-testid="primaryColumn"]'));

    document.querySelectorAll('[role="dialog"], [aria-label^="Timeline:"]').forEach(root => {
        addRoot(root);
    });

    document.querySelectorAll('article').forEach(article => {
        addRoot(
            article.closest('[aria-label^="Timeline:"], [role="dialog"], [data-testid="primaryColumn"], main') ||
            article.parentElement
        );
    });

    if (isXPhotoRoute()) {
        addRoot(document.body);
    }

    if (!roots.size) roots.add(document.body);

    // 时间线、主栏和 main 通常是同一棵子树。保留最外层覆盖，包括照片页外置会话。
    return Array.from(roots).filter(root => {
        for (let parent = root.parentElement; parent; parent = parent.parentElement) {
            if (roots.has(parent)) return false;
        }
        return true;
    });
}

function isXPhotoRoute(): boolean {
    return /\/status\/\d+\/photo\/\d+/.test(location.pathname);
}

// 滚动和换帖由共享的可见性、变更观察器处理。这里只补 SPA 路由。
export function watchXRoute(scan: () => void): () => void {
    let last = location.href;
    const timer = setInterval(() => {
        if (last === location.href) return;
        last = location.href;
        scan();
    }, 1000);
    return () => {
        clearInterval(timer);
        xShowMorePendingTargets = new WeakSet();
    };
}
