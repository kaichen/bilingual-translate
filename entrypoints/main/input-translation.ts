import { nextRequestId } from '../translate/request-id';
import { config } from '../config/config';
import { services } from '../config/option';
import type { TranslateRequest, TranslationResponse } from '../utils/messages';

const triggers: Record<string, string> = { triple_space: ' ', triple_equal: '=', triple_dash: '-' };
type Field = HTMLTextAreaElement | HTMLInputElement;

export function allowsInputTranslation(el: Element | null): el is HTMLElement {
    if (!(el instanceof HTMLElement)) return false;
    if (el.closest('[aria-disabled=true], [aria-readonly=true], [inert]')) return false;
    const autocomplete = el.getAttribute('autocomplete') || '';
    if (/(password|one-time-code|cc-|transaction-|webauthn)/i.test(autocomplete)) return false;
    if (/(password|passwd|passcode|otp|cvv|secret|api[-_]?key|验证码|密码)/i.test(el.id + ' ' + el.getAttribute('name'))) return false;
    if (el instanceof HTMLInputElement && !['text', 'search', 'url', 'email'].includes(el.type)) return false;
    return isField(el) ? !el.readOnly && !el.disabled : el.isContentEditable;
}

function isField(el: HTMLElement): el is Field {
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

function read(el: HTMLElement) {
    return isField(el) ? el.value : el.innerText;
}

function atEnd(el: HTMLElement) {
    if (isField(el)) return el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    const selection = getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed || !el.contains(selection.anchorNode)) return false;
    const tail = selection.getRangeAt(0).cloneRange();
    tail.setEnd(el, el.childNodes.length);
    return !tail.toString().length;
}

function write(el: HTMLElement, text: string) {
    if (isField(el)) {
        // 使用原生 setter，确保受控表单也能收到 input 通知。
        const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
        el.setSelectionRange(text.length, text.length);
    } else {
        el.innerText = text;
        getSelection()?.collapse(el, el.childNodes.length);
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
}

function removeSuffix(el: HTMLElement, text: string) {
    if (isField(el)) return write(el, text);
    const selection = getSelection()!;
    const node = selection.anchorNode;
    if (!(node instanceof Text) || selection.anchorOffset < 2) return;
    const offset = selection.anchorOffset - 2;
    node.deleteData(offset, 2);
    selection.collapse(node, offset);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
}

let dismiss = () => {};
function notice(el: HTMLElement, text: string, kind: 'progress' | 'success' | 'error', action?: { label: string; run: () => void }) {
    dismiss();
    const tip = document.createElement('div');
    tip.id = 'bilingual-input-translation-tooltip';
    tip.className = 'bilingual-input-tooltip ' + kind;
    tip.dataset.btTipTheme = config.theme;
    tip.setAttribute('role', 'status');
    tip.translate = false;
    tip.textContent = text;
    if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = action.label;
        button.addEventListener('mousedown', event => event.preventDefault());
        button.addEventListener('click', () => { dismiss(); action.run(); });
        tip.appendChild(button);
    }
    document.body.appendChild(tip);
    function place() {
        const box = el.getBoundingClientRect();
        const top = box.bottom + 9 + tip.offsetHeight <= innerHeight - 8 ? box.bottom + 9 : box.top - tip.offsetHeight - 9;
        tip.style.top = Math.max(8, Math.min(top, innerHeight - tip.offsetHeight - 8)) + 'px';
        tip.style.left = Math.max(8, Math.min(box.left, innerWidth - tip.offsetWidth - 8)) + 'px';
    }
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const timer = setTimeout(() => close(), kind === 'progress' ? 45000 : action ? 9000 : 4500);
    const close = () => {
        clearTimeout(timer);
        window.removeEventListener('scroll', place, true);
        window.removeEventListener('resize', place);
        el.removeEventListener('input', close);
        tip.remove();
    };
    if (kind === 'success') el.addEventListener('input', close, { once: true });
    dismiss = close;
}

export function setupInputBoxTranslation() {
    let session = 0;
    let previous: { el: HTMLElement; key: string; time: number; count: number } | undefined;
    document.addEventListener('keydown', event => {
        const el = document.activeElement;
        const key = triggers[config.inputBoxTranslationTrigger];
        if (!event.isTrusted || !key || key !== event.key || event.repeat || event.isComposing ||
            event.ctrlKey || event.altKey || event.metaKey || !allowsInputTranslation(el) || !atEnd(el)) {
            previous = undefined;
            return;
        }
        const now = performance.now();
        if (!previous || previous.el !== el || previous.key !== key || now - previous.time > 1000) {
            previous = { el, key, time: now, count: 1 };
            return;
        }
        if (++previous.count !== 3) return;
        previous = undefined;
        const value = read(el);
        if (!value.replaceAll('\u00a0', ' ').endsWith(key.repeat(2))) return;
        const text = value.slice(0, -2);
        if (!text.trim()) return;
        event.preventDefault();
        removeSuffix(el, text);
        if (read(el) !== text) return;
        void translate(el, text, ++session);
    }, true);

    async function translate(el: HTMLElement, text: string, id: number) {
        const targetLang = config.inputBoxTranslationTarget;
        const changed = new AbortController();
        let edited = false;
        const requestId = nextRequestId();
        const invalidate = () => {
            if (edited) return;
            edited = true;
            void browser.runtime.sendMessage({ type: 'cancelTranslation', requestId }).catch(() => {});
        };
        window.addEventListener('pagehide', invalidate, { signal: changed.signal });
        el.addEventListener('input', invalidate, { signal: changed.signal });
        el.addEventListener('blur', invalidate, { signal: changed.signal });
        notice(el, '正在用微软翻译…', 'progress');
        try {
            const response = await browser.runtime.sendMessage({
                type: 'translate', purpose: 'input', service: services.microsoft,
                requestId, origin: text, routeId: config.routeId,
            } satisfies TranslateRequest) as TranslationResponse;
            changed.abort();
            if (session !== id) return;
            if (!el.isConnected || !allowsInputTranslation(el) || config.inputBoxTranslationTrigger === 'disabled' ||
                config.inputBoxTranslationTarget !== targetLang) return dismiss();
            const result = response?.success ? response.result : '';
            if (edited || read(el) !== text || document.activeElement !== el) {
                notice(el, '草稿已更新，保留当前内容', 'success');
            } else if (!result.trim()) {
                throw new Error();
            } else if (result === text) {
                notice(el, '没有需要翻译的内容', 'success');
            } else if (!isField(el) && el.childElementCount > 0) {
                notice(el, '已保留富文本格式', 'success', { label: '复制译文', run: async () => {
                    try { await navigator.clipboard.writeText(result); notice(el, '译文已复制', 'success'); }
                    catch { notice(el, '无法复制译文，请检查剪贴板权限', 'error'); }
                } });
            } else {
                write(el, result);
                notice(el, '已替换为译文', 'success', { label: '撤销', run: () => {
                    if (!allowsInputTranslation(el) || read(el) !== result) return;
                    el.focus();
                    write(el, text);
                    notice(el, '已恢复原文', 'success');
                } });
            }
        } catch {
            if (session === id) notice(el, '翻译失败，已保留草稿。请稍后重试。', 'error');
        } finally {
            changed.abort();
        }
    }
}
