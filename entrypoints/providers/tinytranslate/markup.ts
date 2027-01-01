// TinyTranslate 占位符桥接：
// 1. 无 ⟦...⟧ 直接走纯文本（is_html = false）
// 2. 扁平、无嵌套、paired <= 16、atomic <= 16 且正文无 < / >：
//    ⟦n⟧text⟦/n⟧ <-> <a href="n">text</a>，⟦n⟧ <-> <a href="n" />，is_html = true
//    译后严格栈式还原并校验无残留 HTML 标签，失败则降级切段纯文本
// 3. 嵌套 / 超 16 槽位 / 正文含 < 或 >：按 ⟦/?\d+⟧ 切分逐段走 is_html = false 后原位拼回

const MAX_PAIRED_SLOTS = 16;
const MAX_ATOMIC_SLOTS = 16;
const MARKER_TOKEN_RE = /⟦(\/?)(\d+)⟧/g;
const MARKER_SPLIT_RE = /(⟦\/?\d+⟧)/g;
const EXACT_MARKER_RE = /^⟦\/?\d+⟧$/;
const ANCHOR_TOKEN_RE = /<a href="(\d+)"(?:\s*\/>|>)|<\/a>/g;

export type PreparedMarkup =
    | { mode: 'plain'; text: string }
    | {
        mode: 'html';
        html: string;
        pairedIds: ReadonlySet<string>;
        atomicIds: ReadonlySet<string>;
        expectedOrder: string[];
    }
    | { mode: 'segmented'; parts: MarkupPart[] };

export type MarkupPart =
    | { kind: 'marker'; value: string }
    | { kind: 'text'; prefix: string; core: string; suffix: string; raw: string };

function splitToParts(text: string): MarkupPart[] {
    const pieces = text.split(MARKER_SPLIT_RE);
    const parts: MarkupPart[] = [];
    for (const piece of pieces) {
        if (!piece) continue;
        if (EXACT_MARKER_RE.test(piece)) {
            parts.push({ kind: 'marker', value: piece });
        } else {
            const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(piece)!;
            parts.push({
                kind: 'text',
                prefix: match[1],
                core: match[2],
                suffix: match[3],
                raw: piece,
            });
        }
    }
    return parts;
}

export function prepareTinyTranslateInput(text: string): PreparedMarkup {
    if (!text.includes('⟦') && !text.includes('⟧')) {
        return { mode: 'plain', text };
    }

    const tokens: Array<{ index: number; end: number; closing: boolean; id: string; raw: string }> = [];
    let cursor = 0;
    let proseHasAngle = false;
    let hasStrayBracket = false;

    MARKER_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKER_TOKEN_RE.exec(text)) !== null) {
        const prose = text.slice(cursor, match.index);
        if (prose.includes('⟦') || prose.includes('⟧')) hasStrayBracket = true;
        if (prose.includes('<') || prose.includes('>')) proseHasAngle = true;
        tokens.push({
            index: match.index,
            end: match.index + match[0].length,
            closing: match[1] === '/',
            id: match[2],
            raw: match[0],
        });
        cursor = match.index + match[0].length;
    }
    const tail = text.slice(cursor);
    if (tail.includes('⟦') || tail.includes('⟧')) hasStrayBracket = true;
    if (tail.includes('<') || tail.includes('>')) proseHasAngle = true;

    // 异常括号或正文包含 < / > 时直接走切段纯文本，避免 HTML 解析错乱或标签泄漏
    if (tokens.length === 0 || hasStrayBracket || proseHasAngle) {
        return { mode: 'segmented', parts: splitToParts(text) };
    }

    // 统计每个 id 的开/闭出现情况
    const openCount = new Map<string, number>();
    const closeCount = new Map<string, number>();
    for (const tok of tokens) {
        if (tok.closing) closeCount.set(tok.id, (closeCount.get(tok.id) ?? 0) + 1);
        else openCount.set(tok.id, (openCount.get(tok.id) ?? 0) + 1);
    }

    // 检查是否有重复 id、孤立闭标签、嵌套或超过 16 个槽位
    const pairedIds = new Set<string>();
    const atomicIds = new Set<string>();
    let activeOpen: string | null = null;
    let canUseHtml = true;

    for (const [id, count] of openCount) {
        const closes = closeCount.get(id) ?? 0;
        if (count !== 1 || closes > 1) {
            canUseHtml = false;
            break;
        }
        if (closes === 1) pairedIds.add(id);
        else atomicIds.add(id);
    }
    if (canUseHtml) {
        for (const [id, count] of closeCount) {
            if (count !== 1 || !openCount.has(id)) {
                canUseHtml = false;
                break;
            }
        }
    }
    if (canUseHtml && (pairedIds.size > MAX_PAIRED_SLOTS || atomicIds.size > MAX_ATOMIC_SLOTS)) {
        canUseHtml = false;
    }

    if (canUseHtml) {
        for (const tok of tokens) {
            if (tok.closing) {
                if (activeOpen !== tok.id) {
                    canUseHtml = false;
                    break;
                }
                activeOpen = null;
            } else if (pairedIds.has(tok.id)) {
                // 不允许任何嵌套（含成对内嵌成对）
                if (activeOpen !== null) {
                    canUseHtml = false;
                    break;
                }
                activeOpen = tok.id;
            } else {
                // 不允许在成对标签内嵌独立原子占位符（保持严格扁平，避免模型错位）
                if (activeOpen !== null) {
                    canUseHtml = false;
                    break;
                }
            }
        }
        if (activeOpen !== null) canUseHtml = false;
    }

    if (!canUseHtml) {
        return { mode: 'segmented', parts: splitToParts(text) };
    }

    // 生成扁平 Telegram HTML 锚点
    let html = '';
    let pos = 0;
    const expectedOrder: string[] = [];
    for (const tok of tokens) {
        html += text.slice(pos, tok.index);
        if (tok.closing) {
            html += '</a>';
        } else if (pairedIds.has(tok.id)) {
            html += `<a href="${tok.id}">`;
            expectedOrder.push(`open:${tok.id}`);
        } else {
            html += `<a href="${tok.id}" />`;
            expectedOrder.push(`atomic:${tok.id}`);
        }
        pos = tok.end;
    }
    html += text.slice(pos);

    return { mode: 'html', html, pairedIds, atomicIds, expectedOrder };
}

// 严格栈式还原模型输出的 HTML，校验所有槽位唯一匹配且无任何残留 HTML / 尖括号。
export function restoreTinyTranslateHtml(
    translatedHtml: string,
    plan: Extract<PreparedMarkup, { mode: 'html' }>,
): string | null {
    const usedPairedOpen = new Set<string>();
    const usedPairedClose = new Set<string>();
    const usedAtomic = new Set<string>();
    const stack: string[] = [];

    let out = '';
    let cursor = 0;

    ANCHOR_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ANCHOR_TOKEN_RE.exec(translatedHtml)) !== null) {
        const plain = translatedHtml.slice(cursor, match.index);
        if (plain.includes('<') || plain.includes('>') || plain.includes('⟦') || plain.includes('⟧')) {
            return null;
        }
        out += plain;

        const raw = match[0];
        if (raw === '</a>') {
            const top = stack.pop();
            if (!top || usedPairedClose.has(top)) return null;
            usedPairedClose.add(top);
            out += `⟦/${top}⟧`;
        } else if (raw.endsWith('/>')) {
            const id = match[1];
            if (!plan.atomicIds.has(id) || usedAtomic.has(id) || stack.length > 0) return null;
            usedAtomic.add(id);
            out += `⟦${id}⟧`;
        } else {
            const id = match[1];
            if (!plan.pairedIds.has(id) || usedPairedOpen.has(id)) return null;
            // 还原后也必须保持扁平无嵌套
            if (stack.length > 0) return null;
            usedPairedOpen.add(id);
            stack.push(id);
            out += `⟦${id}⟧`;
        }
        cursor = match.index + raw.length;
    }

    const tail = translatedHtml.slice(cursor);
    if (tail.includes('<') || tail.includes('>') || tail.includes('⟦') || tail.includes('⟧')) {
        return null;
    }
    out += tail;

    if (
        stack.length !== 0 ||
        usedPairedOpen.size !== plan.pairedIds.size ||
        usedPairedClose.size !== plan.pairedIds.size ||
        usedAtomic.size !== plan.atomicIds.size
    ) {
        return null;
    }

    return out;
}

async function translateSegmented(
    parts: MarkupPart[],
    runChunk: (text: string, isHtml: boolean) => Promise<string>,
): Promise<string> {
    const out: string[] = [];
    for (const part of parts) {
        if (part.kind === 'marker') {
            out.push(part.value);
            continue;
        }
        if (!part.core) {
            out.push(part.raw);
            continue;
        }
        const translated = await runChunk(part.core, false);
        out.push(part.prefix + translated + part.suffix);
    }
    return out.join('');
}

export async function translateWithMarkupProtection(
    text: string,
    runChunk: (chunk: string, isHtml: boolean) => Promise<string>,
): Promise<string> {
    const plan = prepareTinyTranslateInput(text);
    if (plan.mode === 'plain') {
        return runChunk(plan.text, false);
    }
    if (plan.mode === 'html') {
        const translatedHtml = await runChunk(plan.html, true);
        const restored = restoreTinyTranslateHtml(translatedHtml, plan);
        if (restored !== null) return restored;
        // 严格还原失败时降级切段纯文本，避免 HTML 残留或占位符损坏
        return translateSegmented(splitToParts(text), runChunk);
    }
    return translateSegmented(plan.parts, runChunk);
}
