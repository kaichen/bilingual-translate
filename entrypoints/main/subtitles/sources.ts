const TRANSCRIPT_CHUNK_WORDS = 9;
const SUBSTACK_VTT_URL_RE = /https:\/\/substackcdn\.com\/video_upload\/[^"'<>\\]+?\.vtt\?[^"'<>\\]+/g;
const WEBVTT_TIMESTAMP = String.raw`(?:\d{1,2}:)?\d{2}:\d{2}[\.,]\d{3}`;
const WEBVTT_TIMING_RE = new RegExp(String.raw`^\s*(${WEBVTT_TIMESTAMP})\s+-->\s+(${WEBVTT_TIMESTAMP})`);

export interface SubtitleCue {
    startMs: number;
    durMs: number;
    text: string;
}

interface Json3Event {
    tStartMs?: number;
    dDurationMs?: number;
    segs?: Array<{ utf8?: string }>;
}

interface Json3Body {
    events?: Json3Event[];
}

export interface SubtitleCueInput {
    startTime: number;
    endTime: number;
    text?: string;
}

export interface TranscriptRowInput {
    startMs: number;
    text: string;
}

export function parseYouTubeJson3Cues(body: string): SubtitleCue[] {
    let parsed: Json3Body;
    try {
        parsed = JSON.parse(body) as Json3Body;
    } catch {
        return [];
    }

    const result: SubtitleCue[] = [];

    if (!Array.isArray(parsed?.events)) return [];
    for (const event of parsed.events) {
        if (!Array.isArray(event?.segs) || !event.segs.length) continue;
        if (!Number.isFinite(event.tStartMs ?? 0) || !Number.isFinite(event.dDurationMs ?? 0)) continue;
        const text = normalizeSubtitleText(event.segs.map(seg => typeof seg?.utf8 === 'string' ? seg.utf8 : '').join(''));
        if (!text) continue;

        const cue: SubtitleCue = {
            startMs: Number(event.tStartMs ?? 0),
            durMs: Number(event.dDurationMs ?? 0),
            text,
        };
        addDedupedCue(result, cue);
    }

    return result;
}

// timedtext 地址上的字幕语言：YouTube 自动翻译时文字是 tlang，否则是 lang。中文统一记为 zh-Hans，与页面侧检测一致。
export function subtitleLanguageFromUrl(url: string): string | undefined {
    let params: URLSearchParams;
    try {
        params = new URL(url, 'https://www.youtube.com').searchParams;
    } catch {
        return undefined;
    }
    const primary = (params.get('tlang') || params.get('lang') || '').trim().toLowerCase().split(/[-_]/)[0];
    if (!primary) return undefined;
    return primary === 'zh' ? 'zh-Hans' : primary;
}

// 字幕是否需要翻译：已是目标语言、或勾选了原文语言而字幕语言不在其中则不翻译；语言未知时翻译。
export function shouldTranslateSubtitle(language: string | undefined, to: string, sourceLanguages: string[] = []): boolean {
    if (!language) return true;
    return language !== to && (!sourceLanguages.length || sourceLanguages.includes(language));
}

// 译文为空或与原文相同即视为无译文（null），浮层只显示原文一行，不把原文再显示一遍。
export function subtitleTranslationOf(origin: string, translation: string): string | null {
    const text = translation.trim();
    return text && text !== origin.trim() ? translation : null;
}

export function normalizeSubtitleText(text: string): string {
    return text
        .replace(/<[^>]*>/g, '')
        .replace(/\u200B/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function textTrackCuesToSubtitleCues(trackCues: ArrayLike<SubtitleCueInput> | Iterable<SubtitleCueInput>): SubtitleCue[] {
    return Array.from(trackCues)
        .map(cue => ({
            startMs: Math.max(0, Math.round(cue.startTime * 1000)),
            durMs: Math.max(1, Math.round((cue.endTime - cue.startTime) * 1000)),
            text: normalizeSubtitleText(cue.text ?? ''),
        }))
        .filter(cue => cue.text);
}

export function parseWebVttCues(body: string): SubtitleCue[] {
    const result: SubtitleCue[] = [];
    const lines = body.replace(/^\uFEFF/, '').split(/\r?\n/);

    for (let index = 0; index < lines.length; index++) {
        const timing = lines[index].match(WEBVTT_TIMING_RE);
        if (!timing) continue;

        const startMs = parseWebVttTimestampMs(timing[1]);
        const endMs = parseWebVttTimestampMs(timing[2]);
        if (startMs === null || endMs === null || endMs <= startMs) continue;

        const textLines: string[] = [];
        index++;
        while (index < lines.length && lines[index].trim()) {
            textLines.push(lines[index]);
            index++;
        }

        const text = normalizeSubtitleText(textLines.join(' '));
        if (!text) continue;

        addDedupedCue(result, {
            startMs,
            durMs: endMs - startMs,
            text,
        });
    }

    return result;
}

export function extractSubstackVttUrl(text: string): string {
    SUBSTACK_VTT_URL_RE.lastIndex = 0;
    const match = SUBSTACK_VTT_URL_RE.exec(text);
    return match?.[0]
        .replace(/\\u0026/g, '&')
        .replace(/\\\//g, '/')
        ?? '';
}

export function isSubstackSubtitleEnabled(trackModes: string[], captionText: string): boolean {
    return trackModes.some(mode => mode !== 'disabled') || Boolean(normalizeSubtitleText(captionText));
}

function parseWebVttTimestampMs(text: string): number | null {
    const parts = text.replace(',', '.').split(':');
    if (parts.length !== 2 && parts.length !== 3) return null;

    const seconds = Number(parts[parts.length - 1]);
    const minutes = Number(parts[parts.length - 2]);
    const hours = parts.length === 3 ? Number(parts[0]) : 0;
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return null;

    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

export function parseSubtitleTimestampMs(text: string): number | null {
    const match = text.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;

    const first = Number(match[1]);
    const second = Number(match[2]);
    const third = match[3] === undefined ? 0 : Number(match[3]);
    return match[3] === undefined
        ? (first * 60 + second) * 1000
        : (first * 3600 + second * 60 + third) * 1000;
}

export function transcriptRowsToSubtitleCues(rows: TranscriptRowInput[]): SubtitleCue[] {
    const result: SubtitleCue[] = [];
    const sortedRows = [...rows].sort((a, b) => a.startMs - b.startMs);

    sortedRows.forEach((row, index) => {
        const chunks = splitTranscriptText(row.text);
        if (!chunks.length) return;

        const nextStartMs = sortedRows[index + 1]?.startMs;
        const rowDurMs = Math.max(1000, (nextStartMs ?? row.startMs + 5000) - row.startMs);
        const chunkDurMs = Math.max(1, Math.round(rowDurMs / chunks.length));

        chunks.forEach((text, chunkIndex) => {
            result.push({
                startMs: row.startMs + chunkIndex * chunkDurMs,
                durMs: chunkDurMs,
                text,
            });
        });
    });

    return result;
}

function splitTranscriptText(text: string): string[] {
    const words = normalizeSubtitleText(text).split(' ').filter(Boolean);
    const chunks: string[] = [];
    let current: string[] = [];

    for (const word of words) {
        current.push(word);
        if (
            current.length >= TRANSCRIPT_CHUNK_WORDS &&
            (/[.!?;:,]$/.test(word) || current.length >= TRANSCRIPT_CHUNK_WORDS + 3)
        ) {
            chunks.push(current.join(' '));
            current = [];
        }
    }

    if (current.length) chunks.push(current.join(' '));
    return chunks;
}

function addDedupedCue(cueList: SubtitleCue[], cue: SubtitleCue): void {
    const previous = cueList[cueList.length - 1];
    if (!previous) {
        cueList.push(cue);
        return;
    }

    const overlapsPrevious = cue.startMs <= previous.startMs + previous.durMs + 500;
    if (cue.text === previous.text && overlapsPrevious) return;

    if (overlapsPrevious && cue.text.startsWith(previous.text)) {
        cueList[cueList.length - 1] = {
            startMs: previous.startMs,
            durMs: Math.max(previous.durMs, cue.startMs + cue.durMs - previous.startMs),
            text: cue.text,
        };
        return;
    }

    if (overlapsPrevious && previous.text.startsWith(cue.text)) return;

    cueList.push(cue);
}
