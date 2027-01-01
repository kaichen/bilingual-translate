// 从同一篇可见文章中按需读取两段。上下文不属于翻译区间，也不会进入编号串。
import { replay } from '../language/v2/dom.mjs';

const article = 'article,[role="article"]';
const excluded = 'aside,nav,blockquote,header,footer,form,figure,figcaption,details:not([open]),' +
    '[role="navigation"],[role="complementary"],[role="note"],[role="banner"],[role="contentinfo"],[data-bt-translated="true"]';
const key = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export function collect(api, target) {
    const current = target.host;
    if (target.kind !== 'element' || !current.matches('p') || current.closest(excluded)) return [];
    const root = current.closest(article);
    if (!root) return [];
    const original = api.captureSegment(target).source;
    if (!original) return [];
    const list = Array.from(root.querySelectorAll('p'));
    const at = list.indexOf(current);
    if (at < 0) return [];
    const seen = new Set([key(original)]), tried = new Set([at]), picked = [];
    function use(i) {
        if (tried.has(i) || i < 0 || i >= list.length) return false;
        tried.add(i);
        const host = list[i];
        if (host.closest(article) !== root || host.closest(excluded) || host.querySelector('[data-bt-translated="true"]') ||
            current.contains(host) || host.contains(current)) {
            return false;
        }
        const ref = {kind: 'element', element: host, host, anchor: host, nodes: [host]};
        const segment = api.captureSegment(ref);
        const value = segment.source;
        if (value.length < 68 || value.includes('://') || (value.match(/\p{L}/gu) ?? []).length < 50) return false;
        const id = key(value);
        if (seen.has(id)) return false;
        const chars = Array.from(value);
        if (chars.length < 68) return false;
        picked.push({ref, segment, text: chars.slice(0, 224).join('')});
        seen.add(id);
        return true;
    }
    for (let i = 0; i < list.length; i++) if (use(i)) break;
    if (picked.length) {
        for (let d = 1; d < list.length; d++) if (use(at - d) || use(at + d)) break;
    }
    return picked;
}

// 复用既有目标段的校验和还原。若选中的邻段被替换、隐藏或重排，则丢弃旧请求的回填。
export function replayArticle(api, target, model, policy, translate) {
    if (policy.page || policy.local || policy.sources?.length || target.host.closest('[lang]')?.getAttribute('lang')?.trim()) {
        return replay(api, target, model, policy, translate);
    }
    const context = collect(api, target);
    if (!context.length) return replay(api, target, model, policy, translate);
    const guarded = {
        ...api,
        stillCurrent(host, segment) {
            if (!api.stillCurrent(host, segment)) return false;
            const now = collect(api, target);
            return now.length === context.length && now.every(({ref, text}, i) =>
                ref.host === context[i].ref.host && text === context[i].text && api.stillCurrent(ref, context[i].segment));
        },
    };
    const neighbors = Object.freeze(context.map(r => r.text));
    return replay(guarded, target, model, {...policy, neighbors}, translate);
}
