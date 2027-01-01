import { describe, expect, it } from 'vitest';
import { shouldSkipTranslation } from '@/entrypoints/utils/common';
import {
    extractCachedLanguages,
    formatBytesMiB,
    normalizeTinyTranslateLang,
    requiredPackFiles,
    resolveSourceLanguage,
    TINYTRANSLATE_LANGUAGES,
} from '@/entrypoints/providers/tinytranslate/lang';

describe('tinytranslate/lang — 语种白名单与归一化', () => {
    it('包含完整 82 个支持语种', () => {
        expect(TINYTRANSLATE_LANGUAGES.length).toBe(82);
        expect(new Set(TINYTRANSLATE_LANGUAGES).size).toBe(82);
        for (const code of TINYTRANSLATE_LANGUAGES) {
            expect(normalizeTinyTranslateLang(code)?.code).toBe(code);
        }
    });

    it('正确映射繁简中文 ctrlMask', () => {
        expect(normalizeTinyTranslateLang('zh-Hans')).toEqual({ code: 'zh', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('zh-CN')).toEqual({ code: 'zh', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('zh-Hant')).toEqual({ code: 'zh', ctrlMask: 1 << 7 });
        expect(normalizeTinyTranslateLang('zh-TW')).toEqual({ code: 'zh', ctrlMask: 1 << 7 });
        expect(normalizeTinyTranslateLang('zh-HK')).toEqual({ code: 'zh', ctrlMask: 2 << 7 });
        expect(normalizeTinyTranslateLang('zh-Hant-HK')).toEqual({ code: 'zh', ctrlMask: 2 << 7 });
    });

    it('归一化 franc 三字码与常见区域码', () => {
        expect(normalizeTinyTranslateLang('cmn')).toEqual({ code: 'zh', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('eng')).toEqual({ code: 'en', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('jpn')).toEqual({ code: 'ja', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('kor')).toEqual({ code: 'ko', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('fra')).toEqual({ code: 'fr', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('deu')).toEqual({ code: 'de', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('spa')).toEqual({ code: 'es', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('rus')).toEqual({ code: 'ru', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('arb')).toEqual({ code: 'ar', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('pes')).toEqual({ code: 'fa', ctrlMask: 0 });
        expect(normalizeTinyTranslateLang('en_GB')).toEqual({ code: 'en', ctrlMask: 1 << 7 });
        expect(normalizeTinyTranslateLang('pt-PT')).toEqual({ code: 'pt', ctrlMask: 1 << 7 });
    });

    it('拒绝 auto / und / 不支持语言', () => {
        expect(normalizeTinyTranslateLang('auto')).toBeUndefined();
        expect(normalizeTinyTranslateLang('und')).toBeUndefined();
        expect(normalizeTinyTranslateLang('')).toBeUndefined();
        expect(normalizeTinyTranslateLang('xx')).toBeUndefined();
    });
});

describe('tinytranslate/lang — resolveSourceLanguage', () => {
    it.each([
        'Inferno did: ⟦1⟧https://en.wikipedia.org/wiki/Inferno_(operating_system)⟦/1⟧',
        'There are quite a few ESP32 cyberdecks around. Popular enough you can get some on Amazon.',
    ])('HN 51128948：英文评论通过页面筛选，自动模式也选英语包：%s', text => {
        const plain = text.replace(/⟦\/?\d+⟧/g, '');
        expect(shouldSkipTranslation(plain, 'zh-Hans', ['en'], () => 'en')).toBe(false);
        expect(resolveSourceLanguage(text, [], 'zh-Hans')).toMatchObject({ skip: false, source: 'en' });
    });

    it('网址不改变正文语种，明确的法语仍使用法语包', () => {
        const text = 'Bonjour tout le monde, ceci est une phrase en francais pour tester le cache.';
        expect(resolveSourceLanguage(text, [], 'zh-Hans')).toMatchObject({ skip: false, source: 'fr' });
        expect(shouldSkipTranslation(text, 'zh-Hans', ['en'], () => 'en')).toBe(true);
        expect(resolveSourceLanguage('中文说明 ⟦1⟧https://en.wikipedia.org/wiki/Operating_system⟦/1⟧', [], 'zh-Hans'))
            .toEqual({ skip: true, reason: 'same-language' });
    });

    it('单选源语时仅对确定等于目标语短路，短英文直接按 sources[0] 翻译', () => {
        expect(resolveSourceLanguage('Our journey begins here.', ['en'], 'zh-Hans')).toEqual({
            skip: false,
            source: 'en',
            target: 'zh',
            ctrlMask: 0,
        });
        expect(resolveSourceLanguage('你好世界，这是一段中文文本。', ['en'], 'zh-Hans')).toEqual({
            skip: true,
            reason: 'same-language',
        });
        expect(resolveSourceLanguage('Hello world', ['zh-Hans'], 'zh-Hant')).toEqual({
            skip: true,
            reason: 'same-language',
        });
    });

    it('自动/多选时短拉丁和短西里尔文本通过脚本兜底', () => {
        expect(resolveSourceLanguage('Our journey begins here.', [], 'zh-Hans')).toEqual({
            skip: false,
            source: 'en',
            target: 'zh',
            ctrlMask: 0,
        });
        expect(resolveSourceLanguage('Our journey begins here.', ['ja', 'fr'], 'zh-Hans')).toEqual({
            skip: false,
            source: 'fr',
            target: 'zh',
            ctrlMask: 0,
        });
        expect(resolveSourceLanguage('Привет мир', [], 'zh-Hans')).toEqual({
            skip: false,
            source: 'ru',
            target: 'zh',
            ctrlMask: 0,
        });
        expect(resolveSourceLanguage('Привіт світ', ['en', 'uk'], 'zh-Hans')).toEqual({
            skip: false,
            source: 'uk',
            target: 'zh',
            ctrlMask: 0,
        });
    });

    it('自动/多选时过滤不在 sources 内或与目标语相同的文本', () => {
        expect(resolveSourceLanguage('こんにちは世界', ['en'], 'zh-Hans')).toEqual({
            skip: false,
            source: 'en',
            target: 'zh',
            ctrlMask: 0,
        });
        expect(resolveSourceLanguage('こんにちは世界', ['en', 'fr'], 'zh-Hans')).toEqual({
            skip: true,
            reason: 'filtered',
        });
        expect(resolveSourceLanguage('こんにちは世界', [], 'zh-Hant')).toEqual({
            skip: false,
            source: 'ja',
            target: 'zh',
            ctrlMask: 1 << 7,
        });
        expect(resolveSourceLanguage('你好世界', [], 'zh-Hans')).toEqual({
            skip: true,
            reason: 'same-language',
        });
    });

    it('空文本/纯数字标点跳过', () => {
        expect(resolveSourceLanguage('', [], 'zh-Hans')).toEqual({ skip: true, reason: 'empty' });
        expect(resolveSourceLanguage('12345 !!!', ['en'], 'zh-Hans')).toEqual({ skip: true, reason: 'empty' });
        expect(resolveSourceLanguage('Hello', [], 'invalid')).toEqual({ skip: true, reason: 'unsupported' });
    });
});

describe('tinytranslate/lang — 模型包清单与辅助函数', () => {
    it('计算 en -> zh-Hans 与多源语清单', () => {
        expect(requiredPackFiles(['en'], 'zh-Hans')).toEqual([
            'core.ttpack',
            'zh.ttpack',
            'zh_out.ttpack',
            'en.ttpack',
            'en_in.ttpack',
        ]);
        expect(requiredPackFiles(['en', 'ja'], 'zh-Hans')).toEqual([
            'core.ttpack',
            'zh.ttpack',
            'zh_out.ttpack',
            'en.ttpack',
            'en_in.ttpack',
            'ja.ttpack',
            'ja_in.ttpack',
        ]);
    });

    it('sources 为空时默认包含 en', () => {
        expect(requiredPackFiles([], 'zh-Hans')).toEqual([
            'core.ttpack',
            'zh.ttpack',
            'zh_out.ttpack',
            'en.ttpack',
            'en_in.ttpack',
        ]);
    });

    it('同语种时去重 emb 文件', () => {
        expect(requiredPackFiles(['en'], 'en')).toEqual([
            'core.ttpack',
            'en.ttpack',
            'en_out.ttpack',
            'en_in.ttpack',
        ]);
    });

    it('提取已缓存语种与格式化体积', () => {
        expect(extractCachedLanguages([
            'core.ttpack',
            'zh.ttpack',
            'zh_out.ttpack',
            'en.ttpack',
            'en_in.ttpack',
            'ja_in.ttpack',
        ])).toEqual(['en', 'ja', 'zh']);
        expect(formatBytesMiB(5 * 1024 * 1024)).toBe('5.0 MiB');
    });
});
