import type { PageState } from '../utils/messages';
import { config } from '../config/config';
import { getMainDomain } from './site-rules';
import { cancelDub, syncDub } from './youtube-dub';
import { CONTROL_SOURCE, MAX_BODY, MESSAGE_SOURCE, trackUrl, videoId } from './subtitles/bridge';
import { parseYouTubeJson3Cues, subtitleLanguageFromUrl } from './subtitles/sources';
import { SubtitleTimeline } from './subtitles/timeline';
import { hideOverlay, overlayState, removeOverlay, showSubtitle } from './subtitles/overlay';
import { supportsSubstack, syncSubstack } from './subtitles/substack';

const timeline = new SubtitleTimeline(render);
let currentVideoId = '';
let currentTrack = '';
let video: HTMLVideoElement | null = null;
let button: HTMLElement | null = null;
let ccActive = false;
let ccObserver: MutationObserver | undefined;
let listeners: AbortController | undefined;
let playback: AbortController | undefined;
let timer: number | undefined;

function isYouTube() {
    return getMainDomain(location.href) === 'youtube.com';
}

export function subtitleState(): PageState['subtitles'] {
    if (!isYouTube() && !supportsSubstack()) return null;
    if (!config.youtubeSubtitle) return 'off';
    if (isYouTube() && !ccActive) return 'cc';
    return overlayState();
}

export function syncSubtitleSettings(reset = false) {
    if (!isYouTube()) {
        syncSubstack(reset);
        return;
    }
    const enabled = config.youtubeSubtitle;
    if (reset) timeline.reset();
    cancelDub();
    if (enabled && !listeners) {
        listeners = new AbortController();
        const { signal } = listeners;
        window.addEventListener('message', handleTimedtextMessage, { signal });
        document.addEventListener('yt-navigate-finish', syncPlayer, { signal });
        document.addEventListener('yt-page-data-updated', syncPlayer, { signal });
        window.addEventListener('pagehide', stopPlayback, { signal });
        window.addEventListener('pageshow', () => { syncPlayer(); render(); }, { signal });
        timer = window.setInterval(syncPlayer, 1000);
    }
    window.postMessage({ source: CONTROL_SOURCE, enabled }, location.origin);
    if (enabled) {
        syncPlayer();
        render();
    } else {
        listeners?.abort();
        listeners = undefined;
        window.clearInterval(timer);
        ccObserver?.disconnect();
        playback?.abort();
        video = button = null;
        ccActive = false;
        stopPlayback();
        removeOverlay();
    }
}

function handleTimedtextMessage(event: MessageEvent) {
    if (!config.youtubeSubtitle || event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (data?.source !== MESSAGE_SOURCE || typeof data.body !== 'string' || data.body.length > MAX_BODY) return;
    const track = trackUrl(data.url);
    if (!track || new URL(track).searchParams.get('v') !== videoId()) return;
    const cues = parseYouTubeJson3Cues(data.body);
    if (!cues.length) return;

    syncPlayer();
    if (currentTrack !== track) cancelDub();
    currentTrack = track;
    timeline.setTrack(track, cues, subtitleLanguageFromUrl(track));
    render();
}

// YouTube 在同一地址也会重建按钮或播放器。解绑旧节点，再挂到当前实例。
function syncPlayer() {
    const nextId = videoId();
    const nextButton = nextId ? document.querySelector<HTMLElement>('.ytp-right-controls .ytp-subtitles-button') : null;
    const nextVideo = nextId ? document.querySelector<HTMLVideoElement>('video.html5-main-video') : null;
    const changed = nextId !== currentVideoId || nextVideo !== video || nextButton !== button;
    if (nextId !== currentVideoId) {
        currentVideoId = nextId;
        currentTrack = '';
        timeline.setTrack('', []);
        removeOverlay();
    }
    if (!changed) return;
    stopPlayback();
    ccObserver?.disconnect();
    playback?.abort();
    button = nextButton;
    video = nextVideo;
    if (button) {
        ccObserver = new MutationObserver(syncCcState);
        ccObserver.observe(button, { attributes: true, attributeFilter: ['aria-pressed'] });
    }
    if (video) {
        playback = new AbortController();
        const { signal } = playback;
        for (const event of ['timeupdate', 'play', 'seeked']) video.addEventListener(event, render, { signal });
        video.addEventListener('pause', cancelDub, { signal });
        video.addEventListener('seeking', stopPlayback, { signal });
        video.addEventListener('ended', stopPlayback, { signal });
    }
    syncCcState();
}

function syncCcState() {
    ccActive = Boolean(config.youtubeSubtitle && button?.getAttribute('aria-pressed') === 'true');
    if (ccActive) render();
    else stopPlayback();
}

function stopPlayback() {
    timeline.stop();
    cancelDub();
    hideOverlay();
}

function render() {
    if (!ccActive || !video?.isConnected || video.seeking || video.ended || !config.youtubeSubtitle) return;
    if (videoId() !== currentVideoId) return syncPlayer();
    const cue = timeline.at(video.currentTime * 1000);
    if (!cue) {
        cancelDub();
        hideOverlay();
        return;
    }
    showSubtitle(video.closest<HTMLElement>('#movie_player, .html5-video-player'), cue);
    syncDub(cue, video);
}
