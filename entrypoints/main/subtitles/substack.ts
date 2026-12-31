import { config } from '../../config/config';
import { getMainDomain } from '../site-rules';
import { hideOverlay, removeOverlay, showSubtitle } from './overlay';
import { SubtitleTimeline } from './timeline';
import {
    extractSubstackVttUrl, isSubstackSubtitleEnabled, normalizeSubtitleText, parseSubtitleTimestampMs,
    parseWebVttCues, textTrackCuesToSubtitleCues, transcriptRowsToSubtitleCues,
    type SubtitleCueInput, type TranscriptRowInput,
} from './sources';

const SUBSTACK_CAPTION_SELECTOR = '[class^="captionsContainer-"], [class*=" captionsContainer-"]';
const SUBSTACK_TRANSCRIPT_SELECTOR = '[class*="transcriptPanel"]';
const SUBSTACK_POLL_MS = 1_000;

const timeline = new SubtitleTimeline(render);
let poll: number | undefined;
let caption: HTMLElement | null = null;
let player: HTMLElement | null = null;
let video: HTMLVideoElement | null = null;
let media = '';
let observer: MutationObserver | undefined;
let events: AbortController | undefined;
let vttRequest: AbortController | undefined;
let vttUrl = '';
let source = '';

export function supportsSubstack() {
    return !!document.querySelector(SUBSTACK_CAPTION_SELECTOR)
        || (getMainDomain(location.href) === 'substack.com' && !!document.querySelector('video'));
}

export function isSubstackPage(href: string, doc: Pick<Document, 'querySelector'> = document): boolean {
    const domain = getMainDomain(href);
    if (domain === 'youtube.com') return false;
    if (domain === 'substack.com') return true;
    return Boolean(
        doc.querySelector(SUBSTACK_CAPTION_SELECTOR)
        || doc.querySelector('link[href*="substackcdn.com"], script[src*="substackcdn.com"], meta[name="generator"][content*="Substack" i]')
    );
}

export function syncSubstack(reset: boolean) {
    if (reset) timeline.reset();
    if (!config.youtubeSubtitle) {
        if (poll !== undefined) {
            window.clearInterval(poll);
            poll = undefined;
            detach();
        }
        return;
    }
    if (poll === undefined) {
        if (!isSubstackPage(location.href)) return;
        poll = window.setInterval(syncPlayer, SUBSTACK_POLL_MS);
    }
    syncPlayer();
}

function stop() {
    timeline.stop();
    vttRequest?.abort();
    vttRequest = undefined;
    hideOverlay();
}

function detach() {
    stop();
    observer?.disconnect();
    events?.abort();
    caption = video = player = null;
    media = vttUrl = source = '';
    timeline.setTrack('', []);
    removeOverlay();
}

function syncPlayer() {
    if (document.hidden) return;
    const next = document.querySelector<HTMLElement>(SUBSTACK_CAPTION_SELECTOR);
    const nextVideo = next ? findSubstackVideo(next) : null;
    const nextMedia = nextVideo?.currentSrc || location.href;
    if (!next) {
        if (caption) detach();
        return;
    }
    if (next !== caption || nextVideo !== video || nextMedia !== media) {
        detach();
        caption = next;
        player = findSubstackPlayer(next);
        video = nextVideo;
        media = nextMedia;
        events = new AbortController();
        const { signal } = events;
        observer = new MutationObserver(render);
        observer.observe(next, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
        for (const event of ['timeupdate', 'seeked', 'play']) video?.addEventListener(event, render, { signal });
        video?.addEventListener('seeking', stop, { signal });
        video?.textTracks?.addEventListener('change', syncPlayer, { signal });
        window.addEventListener('pagehide', stop, { signal });
    }
    if (substackSubtitleEnabled(video, next)) syncSources();
    render();
}

function render() {
    if (!config.youtubeSubtitle || !caption?.isConnected || video?.seeking || !substackSubtitleEnabled(video, caption)) {
        stop();
        return;
    }
    const cue = timeline.at((video?.currentTime ?? 0) * 1000, activeSubstackCaptionText(caption));
    if (cue) showSubtitle(player, cue);
    else hideOverlay();
}

// 原生轨道优先，其次是 VTT 和转录面板。只在来源变化时解析，播放进度事件只查询时间轴。
function syncSources() {
    const track = Array.from(video?.textTracks ?? []).find(item =>
        (item.kind === 'subtitles' || item.kind === 'captions') && item.mode !== 'disabled' && item.cues?.length);
    if (track?.cues) {
        vttRequest?.abort();
        vttRequest = undefined;
        const id = 'native-' + JSON.stringify([track.id, track.language, track.label, track.cues.length]);
        if (source !== id) {
            source = id;
            timeline.setTrack(id, textTrackCuesToSubtitleCues(track.cues as unknown as ArrayLike<SubtitleCueInput>));
        }
        return;
    }
    if (source.startsWith('native-')) {
        source = '';
        timeline.setTrack('', []);
    }
    if (source === 'vtt') return;
    if (!vttUrl) vttUrl = findSubstackVttUrl(video);
    if (vttUrl && !vttRequest) {
        vttRequest = new AbortController();
        void loadVtt(vttUrl, vttRequest.signal);
    }
    const panel = document.querySelector<HTMLElement>(SUBSTACK_TRANSCRIPT_SELECTOR);
    if (!panel) return;
    const id = 'transcript-' + panel.childElementCount + '-' + panel.textContent?.length;
    if (source === id) return;
    const cues = transcriptRowsToSubtitleCues(extractSubstackTranscriptRows(panel));
    if (cues.length) {
        source = id;
        timeline.setTrack('transcript', cues);
    }
}

async function loadVtt(url: string, signal: AbortSignal) {
    try {
        const response = await fetch(url, { credentials: 'omit', signal });
        if (!response.ok) return;
        const cues = parseWebVttCues(await response.text());
        if (signal.aborted || !cues.length) return;
        source = 'vtt';
        timeline.setTrack(url, cues);
        render();
    } catch { /* 无法读取 VTT 时继续使用可见字幕和转录面板。 */ }
}

function substackSubtitleEnabled(video: HTMLVideoElement | null, caption: HTMLElement): boolean {
    const trackModes = Array.from(video?.textTracks ?? [])
        .filter(track => track.kind === 'subtitles' || track.kind === 'captions')
        .map(track => track.mode);
    return isSubstackSubtitleEnabled(trackModes, activeSubstackCaptionText(caption));
}

function activeSubstackCaptionText(caption: HTMLElement): string {
    const style = getComputedStyle(caption);
    if (style.display === 'none' || style.visibility === 'hidden') return '';
    return normalizeSubtitleText(caption.textContent ?? '');
}

function findSubstackVttUrl(video: HTMLVideoElement | null): string {
    for (const track of Array.from(video?.querySelectorAll<HTMLTrackElement>('track') ?? [])) {
        const url = normalizeSubstackVttUrl(track.src || track.getAttribute('src') || '');
        if (url) return url;
    }

    for (const track of Array.from(document.querySelectorAll<HTMLTrackElement>('track'))) {
        const url = normalizeSubstackVttUrl(track.src || track.getAttribute('src') || '');
        if (url) return url;
    }

    for (const script of Array.from(document.scripts)) {
        const url = extractSubstackVttUrl(script.textContent ?? '');
        if (url) return normalizeSubstackVttUrl(url);
    }

    return '';
}

function normalizeSubstackVttUrl(value: string): string {
    const text = value
        .replace(/\\u0026/g, '&')
        .replace(/\\\//g, '/');
    if (!/\.vtt(?:\?|$)/.test(text)) return '';

    try {
        const url = new URL(text, location.href);
        return url.origin === 'https://substackcdn.com' && url.pathname.startsWith('/video_upload/') ? url.href : '';
    } catch {
        return '';
    }
}

function extractSubstackTranscriptRows(panel: HTMLElement): TranscriptRowInput[] {
    const rows = new Map<string, TranscriptRowInput>();

    for (const row of Array.from(panel.querySelectorAll<HTMLElement>('div'))) {
        const timeText = normalizeSubtitleText(row.children[0]?.textContent ?? '');
        const startMs = parseSubtitleTimestampMs(timeText);
        if (startMs === null || row.children.length < 2) continue;

        const wordText = Array.from(row.querySelectorAll<HTMLElement>('[data-word-index]'))
            .map(word => word.textContent ?? '')
            .join(' ');
        const fallbackText = row.children[1]?.textContent?.replace(/^SPEAKER\s+\d+\s*/i, '') ?? '';
        const text = normalizeSubtitleText(wordText || fallbackText);
        if (!text) continue;

        rows.set(`${startMs}:${text}`, { startMs, text });
    }

    return Array.from(rows.values());
}

function findSubstackVideo(caption: HTMLElement): HTMLVideoElement | null {
    const scope = caption.closest('.video-player, .video-player-wrapper, [aria-label="Video player"]') ?? document;
    return scope.querySelector<HTMLVideoElement>('video') ?? document.querySelector<HTMLVideoElement>('video');
}

function findSubstackPlayer(caption: HTMLElement): HTMLElement | null {
    const video = findSubstackVideo(caption);
    let el: HTMLElement | null = caption.parentElement;

    while (el) {
        if (video && !el.contains(video)) {
            el = el.parentElement;
            continue;
        }

        const rect = el.getBoundingClientRect();
        if (getComputedStyle(el).position !== 'static' && rect.width > 0 && rect.height > 0) return el;
        el = el.parentElement;
    }

    return video?.parentElement ?? caption.parentElement;
}
