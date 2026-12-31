import { config } from "@/entrypoints/config/config";
import { detectlang } from "@/entrypoints/utils/common";

// 语速夹在 [0.9, 1.8]：过慢拖沓、过快听不清
const MIN_RATE = 0.9;
const MAX_RATE = 1.8;
// rate=1 时的估算朗读速度：CJK 按字、其余按字符（含空格）
const CJK_CHARS_PER_SEC = 4.5;
const OTHER_CHARS_PER_SEC = 13;

// config.to 与 speechSynthesis voice.lang 的标签差异映射
const PREFERRED_LANG_TAG: Record<string, string> = {
    'zh-Hans': 'zh-CN',
    'zh-Hant': 'zh-TW',
};

interface DubCue {
    startMs: number;
    durMs: number;
    text: string;
    translation?: string | null; // undefined=未译完，null=无译文
}

let lastSpokenKey = '';
let utteranceRefs: SpeechSynthesisUtterance[] = []; // 持引用防 Chrome 播放中 GC 截断
let mutedVideo: HTMLVideoElement | null = null;
let originalMuted = false;

export function dubLangTag(to: string): string {
    return PREFERRED_LANG_TAG[to] ?? to;
}

// 原文模式的朗读语言：franc 检测，未映射的 ISO639-3 三字码浏览器不认，兜底英语
export function dubOriginLang(text: string): string {
    const detected = detectlang(text);
    return /^[a-z]{3}$/.test(detected) ? 'en' : detected;
}

export function pickDubVoice(voices: SpeechSynthesisVoice[], to: string): SpeechSynthesisVoice | undefined {
    const preferred = dubLangTag(to).toLowerCase();
    const primary = preferred.split('-')[0];
    const langOf = (voice: SpeechSynthesisVoice) => voice.lang.toLowerCase().replace('_', '-');

    return voices.find(voice => langOf(voice) === preferred)
        ?? voices.find(voice => langOf(voice).startsWith(`${primary}-`))
        ?? voices.find(voice => langOf(voice) === primary);
}

export function estimateDubRate(text: string, durMs: number): number {
    if (durMs <= 0) return 1;

    const cjkCount = (text.match(/[぀-ヿ㐀-鿿가-힯]/g) ?? []).length;
    const otherCount = text.length - cjkCount;
    const speakMs = (cjkCount / CJK_CHARS_PER_SEC + otherCount / OTHER_CHARS_PER_SEC) * 1000;
    return Math.min(MAX_RATE, Math.max(MIN_RATE, speakMs / durMs));
}

// 由字幕运行时在 activeCue 变化处调用；同一条 cue 重复调用不重复发声。
// 不打断正在朗读的上一条（speechSynthesis 原生排队）；积压超过 1 条时丢弃新 cue 防漂移。
export function syncDub(cue: DubCue, video: HTMLVideoElement) {
    if (!config.youtubeDubbing || video.paused || video.seeking || video.ended) {
        cancelDub();
        return;
    }
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) return;
    if (mutedVideo && mutedVideo !== video) cancelDub();

    // 无译文的行（不需要翻译或翻译失败）朗读原文：视频已静音，跳过会让这一行没有声音
    const useOrigin = config.youtubeDubbingSource === 'origin' || cue.translation === null;
    const text = useOrigin ? cue.text : cue.translation;
    if (!text) return;

    const key = `${cue.startMs}:${cue.text}`;
    if (key === lastSpokenKey) return;
    lastSpokenKey = key;

    // 不为丢弃的字幕静音，也不取消页面已经排队的朗读。
    if (speechSynthesis.pending) return;

    const lang = useOrigin ? dubOriginLang(text) : config.to;
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickDubVoice(speechSynthesis.getVoices(), lang);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? dubLangTag(lang);
    utterance.rate = estimateDubRate(text, cue.durMs);
    function finish(failed: boolean) {
        if (!utteranceRefs.includes(utterance)) return;
        utteranceRefs = utteranceRefs.filter(ref => ref !== utterance);
        if (failed && !utteranceRefs.length) restoreMute();
    }
    utterance.onend = () => finish(false);
    utterance.onerror = () => finish(true);
    utteranceRefs.push(utterance);
    muteVideo(video);
    try {
        speechSynthesis.speak(utterance);
    } catch {
        finish(true);
    }
}

// 暂停/跳转/关 CC/换视频/关开关时调用；重置 key 使恢复播放后当前 cue 从头重读
export function cancelDub() {
    if (!lastSpokenKey && !utteranceRefs.length && !mutedVideo) return;

    lastSpokenKey = '';
    const speaking = utteranceRefs.length > 0;
    utteranceRefs = [];
    restoreMute();
    if (speaking && 'speechSynthesis' in window) speechSynthesis.cancel();
}

function muteVideo(video: HTMLVideoElement) {
    if (mutedVideo === video) return;

    restoreMute();
    mutedVideo = video;
    originalMuted = video.muted;
    video.muted = true;
}

function restoreMute() {
    // 被播放器移除的旧 video 仍可能复用。用户已经手动取消静音时保留新值。
    if (mutedVideo?.muted) mutedVideo.muted = originalMuted;
    mutedVideo = null;
}
