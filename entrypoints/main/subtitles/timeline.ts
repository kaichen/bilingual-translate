import { config } from '../../config/config';
import { subtitleServiceOf } from '../../providers/registry';
import { translateText } from '../../translate/translateApi';
import { shouldTranslateSubtitle, subtitleTranslationOf, type SubtitleCue } from './sources';

const LOOKAHEAD_MS = 75_000;
const MAX_PREFETCH = 8;

export type Caption = SubtitleCue & { translation?: string | null; failed?: boolean };

export function findActiveCue(cues: SubtitleCue[], now: number): SubtitleCue | undefined {
    return cues.find(cue => cue.startMs <= now && now < cue.startMs + Math.max(1, cue.durMs));
}

function key(cue: SubtitleCue) {
    return cue.startMs + ':' + cue.text;
}

// 一个实例对应一个播放器。切换视频、轨道或配置时清空映射，同轨道重复到达只替换时间信息。
export class SubtitleTimeline {
    private track = '';
    private language?: string;
    private cues: SubtitleCue[] = [];
    private results = new Map<string, { translation: string | null; failed?: boolean }>();
    private pending = new Map<string, AbortController>();
    private current = '';

    constructor(private readonly refresh: () => void) {}

    setTrack(track: string, cues: SubtitleCue[], language?: string) {
        if (track !== this.track) this.reset();
        this.track = track;
        this.language = language;
        this.cues = cues;
        const live = new Set(cues.map(key));
        for (const id of this.results.keys()) if (!live.has(id)) this.results.delete(id);
        this.cancelOutside(live);
    }

    private cancelOutside(live: Set<string>) {
        for (const [id, task] of this.pending) {
            if (live.has(id)) continue;
            this.pending.delete(id);
            task.abort();
        }
    }

    stop() {
        this.current = '';
        this.cancelOutside(new Set());
        // 再开 CC、跳转后允许重试失败行，正常播放中不随每次 timeupdate 重试。
        for (const [id, item] of this.results) if (item.failed) this.results.delete(id);
    }

    reset() {
        this.stop();
        this.results.clear();
    }

    at(now: number, fallback = ''): Caption | undefined {
        const active = findActiveCue(this.cues, now)
            ?? (fallback ? { startMs: -1, durMs: 0, text: fallback } : undefined);
        const future = this.cues.filter(cue => cue.startMs > now && cue.startMs <= now + LOOKAHEAD_MS);
        const live = new Set(future.map(key));
        const previous = this.current;
        this.current = active ? key(active) : '';
        // 没有时间戳的可见字幕只保留当前行，避免直播按字更新时无限积累。
        if (previous.startsWith('-1:') && previous !== this.current) this.results.delete(previous);
        if (this.current) live.add(this.current);
        this.cancelOutside(live);
        if (active) this.request(active, 'current');
        for (const cue of future) {
            if (this.pending.size >= MAX_PREFETCH) break;
            this.request(cue, 'prefetch');
        }
        return active && { ...active, ...this.results.get(this.current) };
    }

    private request(cue: SubtitleCue, priority: 'current' | 'prefetch') {
        const id = key(cue);
        if (this.results.has(id) || this.pending.has(id)) return;
        if (!shouldTranslateSubtitle(this.language, config.to, config.sourceLanguages)) {
            this.results.set(id, { translation: null });
            return;
        }
        const controller = new AbortController();
        this.pending.set(id, controller);
        void translateText(cue.text, '', {
            skipLanguageCheck: true, priority, service: subtitleServiceOf(config.service), signal: controller.signal,
        }).then(result => {
            if (!controller.signal.aborted) this.results.set(id, { translation: subtitleTranslationOf(cue.text, result) });
        }, () => {
            if (!controller.signal.aborted) this.results.set(id, { translation: null, failed: true });
        }).finally(() => {
            if (this.pending.get(id) !== controller) return;
            this.pending.delete(id);
            if (this.current === id) this.refresh();
        });
    }
}
