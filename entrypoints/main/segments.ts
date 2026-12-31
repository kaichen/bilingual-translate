import type { TranslationTarget } from './dom';

export const TRANSLATION_UI_SELECTOR = [
    '.bilingual-translate-bilingual-content', '.bilingual-translate-bilingual-text',
    '.bilingual-translate-loading', '.bilingual-input-tooltip', '.bilingual-translate-toast',
    '.bilingual-translate-retry-wrapper', '#fl-youtube-subtitle',
].join(',');

const excluded = [
    '[hidden]', '[inert]', '[aria-hidden="true"]', '.sr-only', '.visually-hidden', '.notranslate',
    '[translate="no"]', '[contenteditable]:not([contenteditable="false"])',
    'script', 'style', 'noscript', 'template', 'code', 'pre', 'kbd', 'samp',
    'input', 'textarea', 'select', 'iframe', 'svg', 'math', 'object', 'canvas', 'audio', 'video',
].join(',');

export function isText(node: Node): node is Text {
    return node.nodeType === Node.TEXT_NODE;
}

function hidden(element: Element) {
    const style = getComputedStyle(element);
    return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
        || style.opacity === '0' || style.contentVisibility === 'hidden';
}

function readable(host: Element, checkStyles: boolean) {
    if (host.closest(excluded + ',' + TRANSLATION_UI_SELECTOR)) return false;
    if (checkStyles) {
        for (let node: Element | null = host; node; node = node.parentElement) {
            if (hidden(node)) return false;
        }
    }
    return true;
}

type Group = { element: Element; nodes: Node[] };
type Slot = { node: Node; parent: Group; group?: Group; label: string };
type Segment = ReturnType<typeof captureSegment>;

// 只在本地保留节点。成对编号代表可翻译的内联节点，单编号代表不可译的原节点。
export function captureSegment(target: TranslationTarget, checkStyles = true) {
    const slots: Slot[] = [];
    const refs: Node[] = [];
    let source = '';
    function group(element: Element, nodes: Node[]): Group {
        return { element, nodes: nodes.filter(n => !(n instanceof Element && n.matches(TRANSLATION_UI_SELECTOR))) };
    }
    function visit(parent: Group): string {
        let result = '';
        for (const node of parent.nodes) {
            refs.push(node);
            if (isText(node)) {
                result += node.data;
                source += node.data;
                continue;
            }
            const slot: Slot = { node, parent, label: '' };
            const id = slots.push(slot);
            result += '⟦' + id + '⟧';
            if (!(node instanceof Element)) continue;
            if (node.matches('br')) slot.label = '\n';
            if (node.matches('code,kbd,samp')) slot.label = '…';
            if (!node.hasChildNodes() || node.matches(excluded + ',button') || (checkStyles && hidden(node))) continue;
            slot.group = group(node, Array.from(node.childNodes));
            result += visit(slot.group) + '⟦/' + id + '⟧';
        }
        return result;
    }

    const root = group(target.host, target.kind === 'element' ? Array.from(target.host.childNodes) : target.nodes);
    const text = readable(target.host, checkStyles) ? visit(root).trim() : '';
    return { root, text, slots, source: source.trim(), refs };
}

export function stillCurrent(target: TranslationTarget, original: Segment): boolean {
    if (!target.host.isConnected) return false;
    if (target.kind === 'node-group' && target.nodes.some((node, i) =>
        node.parentNode !== target.host || (i > 0 && node.previousSibling !== target.nodes[i - 1]))) return false;
    const next = captureSegment(target);
    return original.text === next.text && original.refs.length === next.refs.length
        && original.refs.every((node, i) => node === next.refs[i]);
}

const marker = /⟦(\/?)([1-9]\d*)⟧/g;
type Plan = Map<Group, (Node | string)[]>;

// 先校验整个译文，再写入。允许同级调序，不允许跨父节点、重复、漏号或空链接。
function parse(segment: Segment, result: string): Plan | null {
    if (/<\/?[a-z][^>]*>/i.test(result)) return null;
    const plan: Plan = new Map([[segment.root, []]]);
    const stack: Slot[] = [];
    const used = new Set<Slot>();
    let current = segment.root;
    let offset = 0;
    function append(fragment: string) {
        if (fragment) plan.get(current)!.push(fragment);
    }
    for (const match of result.matchAll(marker)) {
        append(result.slice(offset, match.index));
        offset = match.index! + match[0].length;
        const slot = segment.slots[Number(match[2]) - 1];
        if (!slot) return null;
        if (match[1]) {
            if (stack.pop() !== slot || !plan.get(current)!.length && slot.node.textContent?.trim()) return null;
            current = slot.parent;
        } else {
            if (slot.parent !== current || used.has(slot)) return null;
            used.add(slot);
            plan.get(current)!.push(slot.node);
            if (slot.group) {
                stack.push(slot);
                current = slot.group;
                plan.set(current, []);
            }
        }
    }
    append(result.slice(offset));
    if (used.size !== segment.slots.length || stack.length || /[⟦⟧]/.test(result.replace(marker, ''))) return null;
    // 移动表单、iframe 等节点会重置其运行状态，只允许安全的内联元素调序。
    for (const [{ nodes }, parts] of plan) {
        const fixed = nodes.filter(immovable);
        if (parts.filter(part => typeof part !== 'string' && immovable(part)).some((n, i) => n !== fixed[i])) return null;
    }
    return plan;
}

function immovable(node: Node): boolean {
    if (isText(node)) return false;
    return !(node instanceof Element) || !node.matches('a,em,strong,b,i,u,span,small,sub,sup,mark')
        || !!node.querySelector('iframe,object,input,textarea,select,button,video,audio,[contenteditable]');
}

export function plainTranslation(segment: Segment, result: string): string {
    return result.replace(marker, (_, end, id) => end ? '' : segment.slots[Number(id) - 1]?.label || '').trim();
}

// 仅在顺序确实变化时移动已有节点。按钮、链接和监听器始终归页面所有。
function arrange(parent: Element, nodes: Node[], end: Node | null) {
    for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if ((node.parentNode !== parent || node.nextSibling !== end) && !immovable(node)) parent.insertBefore(node, end);
        end = node;
    }
}

export function applyTranslation(segment: Segment, result: string): (() => void) | null {
    const plan = parse(segment, result);
    if (!plan) return null;

    const undo: (() => void)[] = [];
    for (const [{ element, nodes }, parts] of plan) {
        const texts = nodes.filter(isText);
        const after: Node[] = [];
        let i = 0;
        function write(text: string) {
            const node = texts[i++];
            if (node) {
                const before = node.data;
                if (before !== text) {
                    node.data = text;
                    undo.push(() => {
                        if (node.parentNode === element && node.data === text) node.data = before;
                    });
                }
                after.push(node);
            } else {
                const added = document.createTextNode(text);
                after.push(added);
                undo.push(() => {
                    if (added.parentNode === element && added.data === text) added.remove();
                });
            }
        }
        for (const part of parts) {
            if (typeof part === 'string') write(part);
            else after.push(part);
        }
        // 不删除原 Text，保留脚本持有的引用。
        while (i < texts.length) write('');
        if (nodes.every((node, j) => after[j] === node) && nodes.length === after.length) continue;
        const end = nodes.at(-1)?.nextSibling ?? null;
        arrange(element, after, end);
        undo.push(() => {
            if (after.every((node, j) => node.parentNode === element && (!j || node.previousSibling === after[j - 1]))) {
                arrange(element, nodes, after.at(-1)?.nextSibling ?? null);
            }
        });
    }
    return () => { for (let i = undo.length - 1; i >= 0; i--) undo[i](); };
}

// 逐段提交长正文。优先在句末或空白处断开，保留分隔空白、Unicode 代理对和完整编号。
export function splitSegment(text: string, limit = 1200): string[] {
    const parts: string[] = [];
    let start = 0;
    while (text.length - start > limit) {
        const window = text.slice(start, start + limit);
        const boundary = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'),
            window.lastIndexOf('. '), window.lastIndexOf('\n'));
        let cut = boundary >= limit / 2 ? boundary + 1 : window.lastIndexOf(' ') + 1;
        if (cut < limit / 2) cut = limit;
        const open = window.lastIndexOf('⟦', cut - 1);
        if (open > 0 && open > window.lastIndexOf('⟧', cut - 1) && /^⟦\/?\d+⟧/.test(text.slice(start + open, start + open + 18))) cut = open;
        if (cut > 1 && /[\uD800-\uDBFF]/.test(window[cut - 1])) cut--;
        parts.push(text.slice(start, start + cut));
        start += cut;
    }
    parts.push(text.slice(start));
    return parts;
}
