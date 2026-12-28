// 单语模式译文 HTML 净化：移除危险标签、事件属性与可执行协议，防止不可信接口/模型输出 XSS。
const DANGEROUS_TAGS = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'applet',
    'form', 'input', 'textarea', 'button', 'select', 'option',
    'link', 'meta', 'base', 'noscript', 'template',
]);

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action']);
const UNSAFE_PROTOCOL_RE = /^(?:javascript|vbscript|data\s*:\s*text\/html):/i;
const UNSAFE_STYLE_RE = /(?:expression\s*\(|javascript:|url\s*\(\s*['"]?\s*javascript:)/i;

function isUnsafeUrl(value: string): boolean {
    const normalized = value.replace(/[\u0000-\u0020\u007f]+/g, '');
    return UNSAFE_PROTOCOL_RE.test(normalized);
}

function cleanNode(parent: ParentNode) {
    for (const child of Array.from(parent.childNodes)) {
        if (child.nodeType !== 1) continue;
        const el = child as Element;
        const tag = el.tagName.toLowerCase();
        if (DANGEROUS_TAGS.has(tag)) {
            el.remove();
            continue;
        }
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
                el.removeAttribute(attr.name);
            } else if (URL_ATTRS.has(name) && isUnsafeUrl(attr.value)) {
                el.removeAttribute(attr.name);
            } else if (name === 'style' && UNSAFE_STYLE_RE.test(attr.value)) {
                el.removeAttribute(attr.name);
            }
        }
        cleanNode(el);
    }
}

export function sanitizeTranslatedHtml(html: string): string {
    if (!html || !html.includes('<')) return html;
    const template = document.createElement('template');
    template.innerHTML = html;
    cleanNode(template.content);
    return template.innerHTML;
}
