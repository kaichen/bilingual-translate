// 在生产 captureSegment 的已过滤快照上工作，不重新读取宿主页的 textContent。
const marker = /⟦\/?[1-9]\d*⟧/g;

function language(element) {
    const code = element?.getAttribute('lang')?.trim().split(/[-_]/)[0].toLowerCase();
    return code === 'zh' ? 'zh-Hans' : code || undefined;
}

export function projection(segment) {
    const nodes = new Map(segment.slots.map((s, i) => [s.node, { ...s, id: i + 1 }]));
    const cuts = new Set(), runs = [];
    let raw = '', marked = '';
    const local = language(segment.root.element.closest('[lang]'));
    function walk(group, inherited) {
        for (const node of group.nodes) {
            const slot = nodes.get(node);
            if (!slot) {
                if (node.nodeType !== 3) throw new Error('段落快照已失效');
                runs.push({ start: raw.length, end: raw.length + node.data.length, at: marked.length, lang: inherited });
                raw += node.data;
                marked += node.data;
                continue;
            }
            const boundary = node.nodeType === 1 && (node.matches('br') ||
                (slot.group && node.matches('[lang],bdi,p,li,blockquote,figcaption')));
            if (boundary) cuts.add(raw.length);
            marked += '⟦' + slot.id + '⟧';
            if (slot.group) {
                walk(slot.group, node.hasAttribute('lang') ? language(node) : inherited);
                marked += '⟦/' + slot.id + '⟧';
            }
            if (boundary) cuts.add(raw.length);
        }
    }
    if (segment.text) walk(segment.root);
    if (raw.trim() !== segment.source || marked.trim() !== segment.text) throw new Error('段落快照已失效');
    const left = raw.length - raw.trimStart().length;
    const trim = marked.length - marked.trimStart().length;
    const text = segment.source;
    const bounds = [0, ...Array.from(cuts, at => at - left).filter(at => at > 0 && at < text.length), text.length];
    const slots = [], hints = [];
    for (let i = 1; i < bounds.length; i++) {
        const start = bounds[i - 1], end = bounds[i];
        if (!text.slice(start, end).trim()) continue;
        const lang = runs.find(r => r.start < end + left && r.end > start + left)?.lang;
        if (bounds.length > 2) slots.push(Object.freeze({start, end, lang}));
        if (lang) hints.push(Object.freeze({start, end, lang}));
    }
    const input = { text, local, slots: Object.freeze(slots), hints: Object.freeze(hints) };
    // 将送译的 UTF-16 区间投回编号串。跳过的内容只用于本地重组。
    function requests(ranges) {
        if (/[⟦⟧]/u.test(text)) throw new Error('原文包含保留标记');
        let last = 0;
        return ranges.map(([start, end]) => {
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < last ||
                end <= start || end > text.length || !text.slice(start, end).isWellFormed()) {
                throw new RangeError('区间无效');
            }
            last = end;
            const point = at => {
                const r = runs.find(r => r.start <= left + at && r.end > left + at);
                return r.at + left + at - r.start - trim;
            };
            const from = point(start), to = point(end - 1) + 1;
            const value = segment.text.slice(from, to);
            if (value.replace(marker, '') !== text.slice(start, end)) throw new Error('区间与编号串不符');
            return { from, to, value };
        });
    }
    // captureSegment 去掉了两端空白，回填前只在本地补回。
    const prefix = marked.slice(0, trim), suffix = marked.slice(trim + segment.text.length);
    return {input, requests, prefix, suffix};
}

// 离线回放用。异步结果只在文本、节点身份和语言提示均未变化时交回生产的校验与还原逻辑。
export async function replay(api, target, model, policy, translate) {
    const segment = api.captureSegment(target);
    const { input, requests, prefix, suffix } = projection(segment);
    const parts = requests(model.predict({ ...input, ...policy }).ranges);
    if (!parts.length) return null;
    const signature = JSON.stringify(input);
    function current() {
        if (!api.stillCurrent(target, segment)) return false;
        const now = projection(segment);
        return now.prefix === prefix && now.suffix === suffix && JSON.stringify(now.input) === signature;
    }
    let text = '', at = 0;
    for (const part of parts) {
        const result = await translate(part.value);
        if (!current() || typeof result !== 'string' || !result.trim() ||
            /[⟦⟧]/u.test(result.replace(marker, '')) ||
            (result.match(marker) ?? []).join('') !== (part.value.match(marker) ?? []).join('')) return null;
        text += segment.text.slice(at, part.from) + result;
        at = part.to;
    }
    return api.applyTranslation(segment, prefix + text + segment.text.slice(at) + suffix);
}
