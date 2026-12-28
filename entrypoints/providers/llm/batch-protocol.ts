export const SEGMENT_MARKER = /\[\[(\d+)\]\]/;

export const BATCH_SYSTEM_INSTRUCTION =
    'When the user text contains marker lines such as [[1]] and [[2]], it holds several independent segments: output every marker unchanged on its own line, followed by the translation of that segment only.';

export function hasSegmentMarker(text: string): boolean {
    return SEGMENT_MARKER.test(text);
}

export function keepEdges(source: string, result: string): string {
    return source.match(/^\s*/u)![0] + result.trim() + source.match(/\s*$/u)![0];
}

export function formatBatchSegments(texts: string[]): string {
    return texts.map((text, i) => `[[${i + 1}]]\n${text.trim()}`).join('\n');
}

// 解析带 [[1]] / [[2]] 标记的批量译文；缺失、重复或任意段为空时返回 undefined，由调用方回退逐段翻译。
export function parseBatchSegments(output: string, texts: string[]): string[] | undefined {
    const parts = output.split(new RegExp(SEGMENT_MARKER.source, 'g'));
    const found = new Map<number, string>();
    for (let i = 1; i < parts.length; i += 2) {
        const index = Number(parts[i]);
        if (found.has(index)) return undefined;
        found.set(index, parts[i + 1].trim());
    }
    if (found.size !== texts.length || texts.some((_, i) => !found.get(i + 1))) return undefined;
    return texts.map((text, i) => keepEdges(text, found.get(i + 1)!));
}
