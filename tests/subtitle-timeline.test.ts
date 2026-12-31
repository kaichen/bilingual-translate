import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/entrypoints/config/config', () => ({
    config: { service: 'google', to: 'zh-Hans', sourceLanguages: [] },
}));
vi.mock('@/entrypoints/translate/translateApi', () => ({ translateText: vi.fn() }));

import { translateText } from '../entrypoints/translate/translateApi';
import { trackUrl } from '../entrypoints/main/subtitles/bridge';
import { SubtitleTimeline } from '../entrypoints/main/subtitles/timeline';
import { parseYouTubeJson3Cues } from '../entrypoints/main/subtitles/sources';

const request = vi.mocked(translateText);
const current = { startMs: 10_000, durMs: 4500, text: 'Read this sentence.' };
const future = { startMs: 15_000, durMs: 4000, text: 'Read the next one.' };

describe('字幕任务跟随轨道，而非字幕对象引用', () => {
    beforeEach(() => { request.mockReset(); });

    it('跳进句中先译当前句，同轨重复到达沿用同一个任务和最新时长', async () => {
        const refresh = vi.fn();
        const timeline = new SubtitleTimeline(refresh);
        let finish!: (text: string) => void;
        request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue('下一句');
        timeline.setTrack('video/en', [current, future, { ...future, startMs: 100_000 }], 'en');
        expect(timeline.at(12_000)?.text).toBe(current.text);
        expect(request.mock.calls.map(([text, , opts]) => [text, opts?.priority]))
            .toEqual([[current.text, 'current'], [future.text, 'prefetch']]);
        timeline.setTrack('video/en', [{ ...current, durMs: 4700 }, { ...future }], 'en');
        timeline.at(12_000);
        finish('当前句');
        await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce(), { interval: 1 });
        expect(timeline.at(14_600)).toMatchObject({ translation: '当前句', durMs: 4700 });
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('关 CC、换轨、换配置或跳出预读窗口立即中止旧任务，旧请求无法覆盖同文新句', async () => {
        const timeline = new SubtitleTimeline(vi.fn());
        let old!: (text: string) => void;
        request.mockReturnValueOnce(new Promise(resolve => { old = resolve; })).mockResolvedValue('新字幕');
        timeline.setTrack('id/en', [current], 'en');
        timeline.at(12_000);
        timeline.setTrack('id/fr', [current], 'fr');
        expect(request.mock.calls[0][2]?.signal?.aborted).toBe(true);
        timeline.at(12_000);
        timeline.stop();
        expect(request.mock.calls[1][2]?.signal?.aborted).toBe(true);
        timeline.at(12_000);
        timeline.reset();
        expect(request.mock.calls[2][2]?.signal?.aborted).toBe(true);
        timeline.at(12_000);
        timeline.at(120_000);
        expect(request.mock.calls[3][2]?.signal?.aborted).toBe(true);
        timeline.at(12_000);
        old('旧字幕');
        await Promise.resolve();
        expect(timeline.at(12_000)?.translation).toBe('新字幕');
    });

    it('当前句失败后保留原文，不循环重试。重开 CC 允许重试，目标语言不外发', async () => {
        const timeline = new SubtitleTimeline(vi.fn());
        request.mockRejectedValueOnce(new Error('暂不可用')).mockResolvedValue('重试成功');
        timeline.setTrack('id/en', [current], 'en');
        timeline.at(12_000);
        await Promise.resolve();
        expect(timeline.at(12_000)).toMatchObject({ translation: null, failed: true });
        expect(request).toHaveBeenCalledOnce();
        timeline.stop();
        timeline.at(12_000);
        await Promise.resolve();
        expect(timeline.at(12_000)?.translation).toBe('重试成功');
        timeline.setTrack('id/zh', [current], 'zh-Hans');
        expect(timeline.at(12_000)?.translation).toBeNull();
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('字幕桥只保留 YouTube 字幕地址中的轨道信息', () => {
        const track = 'https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=fr&kind=asr';
        expect(trackUrl(track + '&sig=private&expire=123')).toBe(track);
        for (const url of ['https://example.com/api/timedtext?v=abc', 'https://www.youtube.com/api/timedtext?lang=en',
            'https://www.youtube.com/other?url=/api/timedtext&v=abc']) expect(trackUrl(url)).toBe('');
    });

    it('忽略 JSON 结构损坏、无效时间和错误类型的字幕段', () => {
        for (const payload of [null, { events: {} }, { events: [null, { segs: 'invalid' },
            { segs: [null, { utf8: 3 }] }, { tStartMs: {}, segs: [{ utf8: 'invalid' }] }] }]) {
            expect(parseYouTubeJson3Cues(JSON.stringify(payload))).toEqual([]);
        }
    });
});
