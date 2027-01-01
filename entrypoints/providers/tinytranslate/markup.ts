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
const BATCH_ANCHOR_TOKEN_RE = /<a href="m(\d+)_(\d+)"(?:\s*\/>|>)|<\/a>/g;

export interface TinyTranslateBatchLimits {
    maxSegments: number;
    maxChars: number;
    maxItemChars: number;
    delayMs?: number;
}

export const TINYTRANSLATE_BATCH_LIMITS = {
    page: {
        maxSegments: 4,
        maxChars: 160,
        maxItemChars: 80,
        delayMs: 15,
    },
    subtitle: {
        maxSegments: 2,
        maxChars: 160,
        maxItemChars: 80,
        delayMs: 15,
    },
} as const satisfies Record<'page' | 'subtitle', Required<TinyTranslateBatchLimits>>;

export interface BatchSegmentPlan {
    index: number;
    leading: string;
    trailing: string;
    pairedIds: ReadonlySet<string>;
    atomicIds: ReadonlySet<string>;
    hasMarkers: boolean;
}

export interface PreparedTinyTranslateBatch {
    text: string;
    isHtml: boolean;
    segments: BatchSegmentPlan[];
    pairedCount: number;
    atomicCount: number;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

function splitEdgeWhitespace(text: string): { leading: string; core: string; trailing: string } {
    const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
    return { leading: match[1], core: match[2], trailing: match[3] };
}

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

function buildFlatHtml(
    text: string,
    tokens: Array<{ index: number; end: number; closing: boolean; id: string }>,
    pairedIds: ReadonlySet<string>,
    formatId: (id: string) => string,
): { html: string; expectedOrder: string[] } {
    let html = '';
    let pos = 0;
    const expectedOrder: string[] = [];
    for (const tok of tokens) {
        html += text.slice(pos, tok.index);
        const mappedId = formatId(tok.id);
        if (tok.closing) {
            html += '</a>';
        } else if (pairedIds.has(tok.id)) {
            html += `<a href="${mappedId}">`;
            expectedOrder.push(`open:${tok.id}`);
        } else {
            html += `<a href="${mappedId}" />`;
            expectedOrder.push(`atomic:${tok.id}`);
        }
        pos = tok.end;
    }
    html += text.slice(pos);
    return { html, expectedOrder };
}

function parseFlatMarkup(text: string): {
    tokens: Array<{ index: number; end: number; closing: boolean; id: string; raw: string }>;
    pairedIds: Set<string>;
    atomicIds: Set<string>;
} | null {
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
        return null;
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

    for (const [id, count] of openCount) {
        const closes = closeCount.get(id) ?? 0;
        if (count !== 1 || closes > 1) return null;
        if (closes === 1) pairedIds.add(id);
        else atomicIds.add(id);
    }
    for (const [id, count] of closeCount) {
        if (count !== 1 || !openCount.has(id)) return null;
    }
    if (pairedIds.size > MAX_PAIRED_SLOTS || atomicIds.size > MAX_ATOMIC_SLOTS) {
        return null;
    }

    for (const tok of tokens) {
        if (tok.closing) {
            if (activeOpen !== tok.id) return null;
            activeOpen = null;
        } else if (pairedIds.has(tok.id)) {
            // 不允许任何嵌套（含成对内嵌成对）
            if (activeOpen !== null) return null;
            activeOpen = tok.id;
        } else {
            // 不允许在成对标签内嵌独立原子占位符（保持严格扁平，避免模型错位）
            if (activeOpen !== null) return null;
        }
    }
    if (activeOpen !== null) return null;

    return { tokens, pairedIds, atomicIds };
}

export function prepareTinyTranslateInput(text: string): PreparedMarkup {
    if (!text.includes('⟦') && !text.includes('⟧')) {
        return { mode: 'plain', text };
    }

    const parsed = parseFlatMarkup(text);
    if (!parsed) {
        return { mode: 'segmented', parts: splitToParts(text) };
    }

    const { html, expectedOrder } = buildFlatHtml(text, parsed.tokens, parsed.pairedIds, (id) => id);
    return {
        mode: 'html',
        html,
        pairedIds: parsed.pairedIds,
        atomicIds: parsed.atomicIds,
        expectedOrder,
    };
}

function restoreAnchors(
    translatedHtml: string,
    tokenRe: RegExp,
    parseId: (match: RegExpExecArray) => string | null,
    pairedIds: ReadonlySet<string>,
    atomicIds: ReadonlySet<string>,
): string | null {
    const usedPairedOpen = new Set<string>();
    const usedPairedClose = new Set<string>();
    const usedAtomic = new Set<string>();
    const stack: string[] = [];

    let out = '';
    let cursor = 0;

    tokenRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(translatedHtml)) !== null) {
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
            const id = parseId(match);
            if (!id || !atomicIds.has(id) || usedAtomic.has(id) || stack.length > 0) return null;
            usedAtomic.add(id);
            out += `⟦${id}⟧`;
        } else {
            const id = parseId(match);
            if (!id || !pairedIds.has(id) || usedPairedOpen.has(id)) return null;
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
        usedPairedOpen.size !== pairedIds.size ||
        usedPairedClose.size !== pairedIds.size ||
        usedAtomic.size !== atomicIds.size
    ) {
        return null;
    }

    return out;
}

// 严格栈式还原模型输出的 HTML，校验所有槽位唯一匹配且无任何残留 HTML / 尖括号。
export function restoreTinyTranslateHtml(
    translatedHtml: string,
    plan: Extract<PreparedMarkup, { mode: 'html' }>,
): string | null {
    return restoreAnchors(
        translatedHtml,
        ANCHOR_TOKEN_RE,
        (match) => match[1],
        plan.pairedIds,
        plan.atomicIds,
    );
}

// 判定单段文本是否可进入短段微批（nl_html 协议）。
export function canJoinTinyTranslateBatch(
    text: string,
    maxItemChars: number = TINYTRANSLATE_BATCH_LIMITS.page.maxItemChars,
): boolean {
    if (!text || !text.trim()) return false;
    if (text.length > maxItemChars) return false;
    if (text.includes('\n') || text.includes('\r')) return false;
    if (text.includes('<') || text.includes('>')) return false;
    if (!text.includes('⟦') && !text.includes('⟧')) return true;
    return parseFlatMarkup(text) !== null;
}

// 将多段单行短文本打包为 nl_html 批请求；超出段数/字符数/16槽限制或含不可合批段时返回 null。
export function prepareTinyTranslateBatch(
    texts: string[],
    limits: TinyTranslateBatchLimits = TINYTRANSLATE_BATCH_LIMITS.page,
): PreparedTinyTranslateBatch | null {
    if (texts.length === 0 || texts.length > limits.maxSegments) return null;

    const segments: BatchSegmentPlan[] = [];
    const payloadLines: string[] = [];
    let isHtml = false;
    let pairedCount = 0;
    let atomicCount = 0;

    for (let i = 0; i < texts.length; i++) {
        const text = texts[i];
        if (!canJoinTinyTranslateBatch(text, limits.maxItemChars)) return null;

        const { leading, core, trailing } = splitEdgeWhitespace(text);
        if (!core.includes('⟦') && !core.includes('⟧')) {
            segments.push({
                index: i,
                leading,
                trailing,
                pairedIds: EMPTY_ID_SET,
                atomicIds: EMPTY_ID_SET,
                hasMarkers: false,
            });
            payloadLines.push(core);
            continue;
        }

        const parsed = parseFlatMarkup(core);
        if (!parsed) return null;
        pairedCount += parsed.pairedIds.size;
        atomicCount += parsed.atomicIds.size;
        if (pairedCount > MAX_PAIRED_SLOTS || atomicCount > MAX_ATOMIC_SLOTS) return null;

        isHtml = true;
        const { html } = buildFlatHtml(core, parsed.tokens, parsed.pairedIds, (id) => `m${i}_${id}`);
        segments.push({
            index: i,
            leading,
            trailing,
            pairedIds: parsed.pairedIds,
            atomicIds: parsed.atomicIds,
            hasMarkers: true,
        });
        payloadLines.push(html);
    }

    const text = payloadLines.join('\n');
    if (text.length > limits.maxChars) return null;

    return { text, isHtml, segments, pairedCount, atomicCount };
}

// 严格按行拆回并还原 nl_html 微批结果；任何校验不通过返回 null 触发降级。
export function restoreTinyTranslateBatch(
    translated: string,
    plan: PreparedTinyTranslateBatch,
): string[] | null {
    if (!translated || plan.segments.length === 0) return null;

    const lines = translated.split('\n');
    if (lines.length !== plan.segments.length) return null;

    const out: string[] = [];
    for (let i = 0; i < plan.segments.length; i++) {
        const seg = plan.segments[i];
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) return null;

        if (!plan.isHtml) {
            if (trimmed.includes('⟦') || trimmed.includes('⟧')) return null;
            out.push(seg.leading + trimmed + seg.trailing);
            continue;
        }

        const restored = restoreAnchors(
            trimmed,
            BATCH_ANCHOR_TOKEN_RE,
            (match) => (Number(match[1]) === seg.index ? match[2] : null),
            seg.pairedIds,
            seg.atomicIds,
        );
        if (restored === null) return null;

        const core = restored.trim();
        if (!core) return null;
        out.push(seg.leading + core + seg.trailing);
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
