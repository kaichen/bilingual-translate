import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import {
    ALL_LANGS,
    CYR_LANGS,
    DEFAULT_PARAMS,
    HAN_LANGS,
    LATIN_LANGS,
    calibratedSoftmax,
    decide,
    decideSegment,
    extractScriptLogits,
    mergeParams,
    smoothGapThreshold,
} from './rules.mjs';
import {
    calibrateAll,
    computeEce,
    computeNll,
    fitScriptThresholds,
    fitTemperature,
} from './calibrate.mjs';

function makeStats(overrides = {}) {
    return {
        letters: 0,
        latin: 0,
        cyr: 0,
        han: 0,
        kana: 0,
        hangul: 0,
        foreignScript: 0,
        foreignLat: 0,
        foreignCyr: 0,
        ruUnique: 0,
        ukUnique: 0,
        wordCount: 0,
        latinWords: 0,
        ...overrides,
    };
}

// ---------------------------------------------------------------------------
// 根因 1：跨字系 bias 污染隔离
// ---------------------------------------------------------------------------
test('根因 1：纯拉丁文本严格隔离非拉丁 logits 与跨字系先验', () => {
    // 模拟旧版 11 类表：zh-Hans 拥有超高 bias (+3.675)，en (+2.0) 次之，de (+0.1) 极低
    const legacyLogits = [3.675, 2.0, 2.214, 2.181, -0.5, 0.2, 0.1, -0.8, -0.7, -0.9, 0.1];
    const isolated = extractScriptLogits({ langs: ALL_LANGS, logits: legacyLogits }, 'latin');
    assert.deepEqual(isolated.langs, LATIN_LANGS);
    assert.equal(isolated.logits.length, 6);
    assert.deepEqual(isolated.logits, [2.0, -0.5, 0.1, -0.8, -0.7, -0.9]);

    // 即使 page='zh-Hans' 且 zh-Hans 原始 logit 最高，纯拉丁文本也绝不能被判为 zh-Hans 或跳过
    const verdict = decide({
        stats: makeStats({ letters: 24, latin: 24, wordCount: 4, latinWords: 4 }),
        scored: { script: 'latin', langs: ALL_LANGS, logits: legacyLogits },
        policy: { to: 'zh-Hans', sources: [], page: 'zh-Hans', local: 'zh-Hans' },
    });
    assert.equal(verdict.lang, 'en');
    assert.equal(verdict.send, true);
});

test('根因 1：纯西里尔文本绝不让拉丁/汉字参与竞争', () => {
    const legacyLogits = [5.0, 4.0, 2.0, 2.0, 1.0, 2.1, 1.0, 1.0, 1.0, 1.0, 0.4];
    const isolated = extractScriptLogits({ langs: ALL_LANGS, logits: legacyLogits }, 'cyrillic');
    assert.deepEqual(isolated.langs, CYR_LANGS);
    assert.deepEqual(isolated.logits, [2.1, 0.4]);

    const verdict = decide({
        stats: makeStats({ letters: 30, cyr: 30, ruUnique: 1, wordCount: 5 }),
        scored: { script: 'cyrillic', langs: ALL_LANGS, logits: legacyLogits },
        policy: { to: 'en', sources: [], page: 'zh-Hans' },
    });
    assert.equal(verdict.lang, 'ru');
    assert.equal(verdict.send, true);
});

test('根因 1：纯汉字文本严格隔离到 Han 2-way (zh-Hans vs ja)', () => {
    const legacyLogits = [1.8, 9.0, 0.5, 4.0, 0.1, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1];
    const isolated = extractScriptLogits({ langs: ALL_LANGS, logits: legacyLogits }, 'han');
    assert.deepEqual(isolated.langs, HAN_LANGS);
    assert.deepEqual(isolated.logits, [1.8, 0.5]);

    const verdict = decide({
        stats: makeStats({ letters: 8, han: 8 }),
        scored: { script: 'han', langs: ALL_LANGS, logits: legacyLogits },
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(verdict.lang, 'zh-Hans');
    assert.equal(verdict.send, false);
});

// ---------------------------------------------------------------------------
// 根因 2：分字系温度校准 + 按长度平滑的后验概率/动作分差
// ---------------------------------------------------------------------------
test('根因 2：长度平滑阈值无悬崖跳变，显著优于旧版一刀切 shortGap=5', () => {
    const cfg = DEFAULT_PARAMS.latin;
    const g8 = smoothGapThreshold(8, cfg, true);
    const g20 = smoothGapThreshold(20, cfg, true);
    const g50 = smoothGapThreshold(50, cfg, true);
    const g60 = smoothGapThreshold(60, cfg, true);
    assert.ok(g8 < 5.0, `8 字母短句阈值应 < 5.0，实得 ${g8}`);
    assert.ok(g8 > g20 && g20 > g50 && g50 > g60, '阈值应随长度单调平滑下降');
    assert.equal(g60, cfg.longGapTarget);

    // 模拟 16 字母同语短句，旧 shortGap=5 会误送（实际分差 2.8 且 top-1 校准后概率 > 0.85）
    const shortGap = smoothGapThreshold(16, cfg, true);
    assert.ok(2.8 > shortGap, `16 字母分差 2.8 应超过平滑阈值 ${shortGap.toFixed(2)}`);
    const verdict = decide({
        stats: makeStats({ letters: 16, latin: 16, wordCount: 3, latinWords: 3 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [3.2, 0.4, 0.1, -0.2, 0.0, -0.1] },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(verdict.lang, 'en');
    assert.equal(verdict.send, false);

    // 但低置信度（分差仅 0.6）的短句仍保守送译，防止漏译
    const ambiguous = decide({
        stats: makeStats({ letters: 12, latin: 12, wordCount: 2, latinWords: 2 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [1.1, 0.5, 0.2, 0.1, 0.0, 0.0] },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(ambiguous.send, true);
});

test('根因 2：Temperature Scaling 能显著降低过度自信模型的 NLL 和 ECE', () => {
    // 构造过度自信 logits：多数样本预测正确但 20% 样本标错，未缩放时过度自信
    const samples = [];
    for (let i = 0; i < 200; i++) {
        const correct = i % 5 !== 0;
        samples.push({
            logits: [4.5, 0.0, 0.0, 0.0, 0.0, 0.0],
            labelIdx: correct ? 0 : 1,
        });
    }
    const fit = fitTemperature(samples);
    assert.ok(fit.temperature > 1.5, `过度自信应学到 T > 1.5，实得 ${fit.temperature}`);
    assert.ok(fit.nllAfter < fit.nllBefore, '温度校准应降低 NLL');
    assert.ok(fit.eceAfter < fit.eceBefore, '温度校准应降低 ECE');
    assert.ok(Math.abs(computeNll(samples, fit.temperature) - fit.nllAfter) < 1e-4);
    assert.ok(Math.abs(computeEce(samples, fit.temperature) - fit.eceAfter) < 1e-4);

    // softmax 概率和为 1 且温度升高使分布更平缓
    const sharp = calibratedSoftmax([3, 0, 0], 1.0);
    const smooth = calibratedSoftmax([3, 0, 0], 3.0);
    assert.ok(Math.abs(sharp.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.ok(smooth[0] < sharp[0]);
});

test('根因 2：fitScriptThresholds 与 calibrateAll 满足分来源漏译 < 0.5% 并最小化多送', () => {
    const tempSamples = { latin: [], cyrillic: [], han: [] };
    const decisionSamples = { latin: [], cyrillic: [], han: [] };

    for (let i = 0; i < 300; i++) {
        // 目标语（应跳过）：分差大多在 2.0..4.5
        const margin = 2.0 + (i % 10) * 0.28;
        tempSamples.latin.push({ logits: [margin, 0, 0, 0, 0, 0], labelIdx: 0 });
        decisionSamples.latin.push({
            source: i % 2 === 0 ? 'ui' : 'prose',
            action: 'target',
            expectedSend: false,
            stats: makeStats({ letters: 14, latin: 14, wordCount: 3, latinWords: 3 }),
            scored: { script: 'latin', langs: LATIN_LANGS, logits: [margin, 0, 0, 0, 0, 0] },
            policy: { to: 'en', sources: [] },
        });
    }
    for (let i = 0; i < 300; i++) {
        // 非目标语（应送译）：真实 fr 但偶有 1 条误偏 en 的低分差噪声
        const isNoise = i === 0;
        const logits = isNoise ? [1.2, 0.3, 0, 0, 0, 0] : [0.2, 3.0, 0, 0, 0, 0];
        tempSamples.latin.push({ logits, labelIdx: 1 });
        decisionSamples.latin.push({
            source: i % 2 === 0 ? 'ui' : 'prose',
            action: 'translate',
            expectedSend: true,
            stats: makeStats({ letters: 14, latin: 14, wordCount: 3, latinWords: 3 }),
            scored: { script: 'latin', langs: LATIN_LANGS, logits },
            policy: { to: 'en', sources: [] },
        });
    }

    const { params, report } = calibrateAll({ tempSamples, decisionSamples }, { maxMissedRate: 0.0045 });
    assert.ok(report.latin.thresholds.satisfiedRecall);
    assert.equal(report.latin.thresholds.overall.missed, 0);
    // 校准后的阈值不应退回粗暴的 5.0，应能正确跳过大部分同语短句
    assert.ok(report.latin.thresholds.overall.redundant < 60,
        `应显著降低同语多送，实得 ${report.latin.thresholds.overall.redundant}/300`);
    const merged = mergeParams(params);
    assert.equal(merged.temperature.latin, params.temperature.latin);
});

// ---------------------------------------------------------------------------
// 根因 3：韩语 hangul >= 1（修复 81 条 1-2 谚文短词误判）
// ---------------------------------------------------------------------------
test('根因 3：1-2 个谚文的韩语短词直接判 ko，但假名/西里尔占优时不误判', () => {
    // 1 个谚文（如 UI 短词 "닫" / "홈" / "저장"）
    const ko1 = decide({
        stats: makeStats({ letters: 1, hangul: 1 }),
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(ko1.lang, 'ko');
    assert.equal(ko1.send, true);

    // 2 个谚文混短英文缩写（如 "API 설정"）
    const ko2 = decide({
        stats: makeStats({ letters: 5, hangul: 2, latin: 3, wordCount: 2, latinWords: 1 }),
        policy: { to: 'ko', sources: [] },
    });
    assert.equal(ko2.lang, 'ko');
    assert.equal(ko2.send, false);

    // 1-2 个谚文混英文 API/许可证短标签（如 "Apache License, 버전 2.0"）
    const koApi = decide({
        stats: makeStats({ letters: 15, hangul: 2, latin: 13, wordCount: 3, latinWords: 2 }),
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(koApi.lang, 'ko');
    assert.equal(koApi.send, true);

    // 2 个谚文但大量假名占优的日文百科词条：不得判为 ko
    const jaWithHg = decide({
        stats: makeStats({ letters: 135, hangul: 1, kana: 70, han: 64 }),
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(jaWithHg.lang, 'ja');

    // 3 个谚文但大量西里尔占优的乌语词条：不得判为 ko
    const ukWithHg = decide({
        stats: makeStats({ letters: 248, hangul: 3, cyr: 242, han: 3, ukUnique: 12 }),
        scored: { script: 'cyrillic', langs: CYR_LANGS, logits: [0.5, 4.2] },
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(ukWithHg.lang, 'uk');

    // 少量谚文出现在拉丁长句中（hangul * 3 < latin）：不得强判为 ko
    const enWithHg = decide({
        stats: makeStats({ letters: 30, hangul: 2, latin: 28, wordCount: 5, latinWords: 5 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [4.5, 0.2, 0.1, 0.0, 0.0, 0.0] },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(enWithHg.lang, 'en');
    assert.equal(enWithHg.send, false);

    // 韩语为主但夹杂少量俄语人名注释（wiki 常见）：仍判 ko
    const koWithCyrGloss = decide({
        stats: makeStats({ letters: 100, hangul: 61, cyr: 39 }),
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(koWithCyrGloss.lang, 'ko');
});

// ---------------------------------------------------------------------------
// 根因 4：俄语/乌语长段判据（不再被 1024 词表误杀）
// ---------------------------------------------------------------------------
test('根因 4：俄语长段 ru=23.5 vs uk=15.1 且含俄独有字母时不再被误杀', () => {
    const verdict = decide({
        stats: makeStats({ letters: 180, cyr: 175, latin: 5, ruUnique: 6, ukUnique: 0, wordCount: 25 }),
        scored: { script: 'cyrillic', langs: CYR_LANGS, logits: [23.5, 15.1] },
        // 65536-bit 位图下强屈折俄语典型覆盖（word 较低但 trigram 稳定）
        vocab: { words: 0.18, grams: 0.80, frequent: 0.08 },
        policy: { to: 'ru', sources: [] },
    });
    assert.equal(verdict.lang, 'ru');
    assert.equal(verdict.send, false);
});

test('根因 4：乌语含少量俄语地名注释（ukUnique >> ruUnique）仍稳定判 uk', () => {
    const verdict = decide({
        stats: makeStats({ letters: 150, cyr: 150, ruUnique: 1, ukUnique: 9, wordCount: 20 }),
        scored: { script: 'cyrillic', langs: CYR_LANGS, logits: [6.0, 5.2] },
        vocab: { words: 0.05, grams: 0.25 },
        policy: { to: 'uk', sources: [] },
    });
    assert.equal(verdict.lang, 'uk');
    assert.equal(verdict.send, false);
});

test('根因 4：非俄乌西里尔字母（白俄 ў / 塞尔维亚 љ 等）与拉丁借字（oss æ / chv ăĕç / kom ӧ）精准拦截', () => {
    // 非俄乌西里尔字母
    const bel = decide({
        stats: makeStats({ letters: 120, cyr: 120, foreignCyr: 4, ukUnique: 3 }),
        scored: { script: 'cyrillic', langs: CYR_LANGS, logits: [1.0, 3.0] },
        policy: { to: 'ru', sources: [] },
    });
    assert.equal(bel.lang, undefined);
    assert.equal(bel.send, true);
    assert.equal(bel.reason, 'foreign-cyr');

    // 奥塞梯语（无 foreignCyr，但在西里尔词内混用 æ）
    const ossText = 'Лаборатори бындурæвæрд æрцыд 2002-аг азы политикон зонæдты кандидат.';
    const oss = decide({
        text: ossText,
        stats: makeStats({ letters: 55, cyr: 50, latin: 5, foreignCyr: 0, ruUnique: 2 }),
        scored: { script: 'cyrillic', langs: CYR_LANGS, logits: [14.0, 4.0] },
        policy: { to: 'ru', sources: [] },
    });
    assert.equal(oss.lang, undefined);
    assert.equal(oss.send, true);
    assert.equal(oss.reason, 'foreign-cyr-homoglyph');

    // 楚瓦什语（无 foreignCyr，但在西里尔词内混用 ă / ĕ / ç）
    const chvText = 'Вĕренсе тухнă хыççăн ĕç шырама пикеннĕ. Тĕрĕсрĕх пулнă.';
    const chv = decide({
        text: chvText,
        stats: makeStats({ letters: 45, cyr: 36, latin: 9, foreignCyr: 0, ruUnique: 1 }),
        scored: { script: 'cyrillic', langs: CYR_LANGS, logits: [12.0, 3.0] },
        policy: { to: 'ru', sources: [] },
    });
    assert.equal(chv.lang, undefined);
    assert.equal(chv.send, true);
    assert.equal(chv.reason, 'foreign-cyr-homoglyph');
});

// ---------------------------------------------------------------------------
// 根因 5：CJK 夹杂 4+ 拉丁词专名保护（排除粤语与长段文言文）
// ---------------------------------------------------------------------------
test('根因 5：中文主句夹杂 4+ 拉丁专名仍走 Han 专家而不被拉丁淹没', () => {
    const text = '有一个叫做Mercat de la Concepcie的市场。';
    // han=10, latin=18 -> 10 * 3 = 30 >= 18
    const verdict = decide({
        text,
        stats: makeStats({ letters: 28, han: 10, latin: 18, wordCount: 6, latinWords: 4 }),
        // 即使拉丁专家误给 es 高分，也不得介入 Han 决策
        scored: { script: 'han', langs: HAN_LANGS, logits: [4.2, 0.3] },
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(verdict.lang, 'zh-Hans');
    assert.equal(verdict.send, false);
});

test('根因 5：德语/西语长句仅夹杂少量汉字专名时不得误判为中文', () => {
    const verdict = decide({
        stats: makeStats({ letters: 175, han: 6, latin: 169, wordCount: 27, latinWords: 27 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [0.3, 0.4, 8.2, 0.2, 0.1, 0.0] },
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(verdict.lang, 'de');
    assert.equal(verdict.send, true);
});

test('根因 5：粤语排除、长段文言文降级为弱证据，且不误伤含“其他/其它”的短 UI 文案', () => {
    // 粤语
    const yue = decide({
        text: '佢哋今日去咗边度食嘢？唔该晒！',
        stats: makeStats({ letters: 12, han: 12 }),
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(yue.lang, undefined);
    assert.equal(yue.send, true);
    assert.equal(yue.reason, 'cantonese-excluded');

    // 长段文言文（繁体古文，无现代白话字，>= 20 汉字）
    const lzhText = '子曰學而時習之不亦說乎有朋自遠方來不亦樂乎人不知而不慍不亦君子乎';
    const lzh = decide({
        text: lzhText,
        stats: makeStats({ letters: lzhText.length, han: lzhText.length }),
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(lzh.lang, undefined);
    assert.equal(lzh.possible, 'zh-Hans');
    assert.equal(lzh.send, true);
    assert.equal(lzh.reason, 'classical-zh-weak');

    // 含“其”的短中文 UI 文案（不应被文言文误伤）
    const uiZh = decide({
        text: '其他应用',
        stats: makeStats({ letters: 4, han: 4 }),
        scored: { script: 'han', langs: HAN_LANGS, logits: [2.8, 0.2] },
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(uiZh.lang, 'zh-Hans');
    assert.equal(uiZh.send, false);

    // 中文长段夹杂少量日文作品假名标题（kana < han * 0.15）：不得强制判 ja，应路由 Han 专家
    const zhWithJaTitle = decide({
        text: '第二款作品在1987年推出，遊戲內容與前作不同。',
        stats: makeStats({ letters: 132, han: 120, kana: 8, latin: 4 }),
        scored: { script: 'han', langs: HAN_LANGS, logits: [3.6, 0.4] },
        policy: { to: 'zh-Hans', sources: [] },
    });
    assert.equal(zhWithJaTitle.lang, 'zh-Hans');
    assert.equal(zhWithJaTitle.send, false);
});

// ---------------------------------------------------------------------------
// 根因 6：局部强证据（Max-Evidence）融合
// ---------------------------------------------------------------------------
test('根因 6：通用英文前缀后接强德语词（>=4 词）时通过 Max-Evidence 救回德语', () => {
    // 模拟 "GNU Lesser General Public License, Version 2.1 oder neuer"
    // 均值池化因英文通用前缀略偏 en (2.1 vs de 1.7)，但词级最强证据指向 de (wordEvidenceGap=4.2)
    const withoutMax = decide({
        stats: makeStats({ letters: 48, latin: 48, wordCount: 8, latinWords: 8 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [2.1, 0.1, 1.7, -0.2, 0.0, -0.3] },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(withoutMax.lang, 'en');

    const withMax = decide({
        stats: makeStats({ letters: 48, latin: 48, wordCount: 8, latinWords: 8 }),
        scored: {
            script: 'latin',
            langs: LATIN_LANGS,
            logits: [2.1, 0.1, 1.7, -0.2, 0.0, -0.3],
            maxWordLang: 'de',
            wordEvidenceGap: 4.2,
        },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(withMax.lang, 'de');
    assert.equal(withMax.send, true);
    assert.equal(withMax.reason, 'send-max-evidence');
});

test('根因 6：整句信号极强时不让单个偶发外语借词翻盘', () => {
    const verdict = decide({
        stats: makeStats({ letters: 80, latin: 80, wordCount: 14, latinWords: 14 }),
        scored: {
            script: 'latin',
            langs: LATIN_LANGS,
            logits: [12.0, 0.5, 0.2, 0.1, 0.0, 0.0],
            maxWordLang: 'fr',
            wordEvidenceGap: 3.0,
        },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(verdict.lang, 'en');
    assert.equal(verdict.send, false);
});

// ---------------------------------------------------------------------------
// 根因 7：开放集（unknown）拦截
// ---------------------------------------------------------------------------
test('根因 7：Unicode 扩展字系/拉丁扩展字母瞬判及指定源语言列表排除行为', () => {
    // 非 11 语字系（如阿萨姆/孟加拉/阿拉伯/希腊）默认必须送译
    const foreign = decide({
        stats: makeStats({ letters: 40, foreignScript: 38, latin: 2 }),
        policy: { to: 'en', sources: [] },
    });
    assert.equal(foreign.lang, undefined);
    assert.equal(foreign.send, true);
    assert.equal(foreign.reason, 'foreign-script');

    // 当用户明确仅翻译 ['en', 'fr'] 且整段完全是未知非拉丁字系时，安全跳过
    const foreignExcluded = decide({
        stats: makeStats({ letters: 40, foreignScript: 40 }),
        policy: { to: 'zh-Hans', sources: ['en', 'fr'] },
    });
    assert.equal(foreignExcluded.send, false);
    assert.equal(foreignExcluded.reason, 'foreign-script-excluded');

    // 非 6 语拉丁扩展变音符（波兰/捷克/土耳其/越南）
    const polish = decide({
        stats: makeStats({ letters: 50, latin: 50, foreignLat: 5, wordCount: 8, latinWords: 8 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [1.0, 0.8, 0.6, 0.2, 0.1, 0.0] },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(polish.lang, undefined);
    assert.equal(polish.send, true);
    assert.equal(polish.reason, 'foreign-lat');

    // 长段英语参考文献（citation guard）应拒判回退为 unknown 并送译
    const bibText = 'Smith, J. and Brown, A. (2019). Neural models in linguistics. Journal of NLP.';
    const bib = decide({
        text: bibText,
        stats: makeStats({ letters: 65, latin: 65, wordCount: 12, latinWords: 12 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [14.0, 2.0, 1.0, 0.5, 0.5, 0.5] },
        vocab: { words: 0.40, grams: 0.72, frequent: 0.18 },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(bib.lang, undefined);
    assert.equal(bib.send, true);
    assert.equal(bib.reason, 'latin-bibliography-reject');

    // 正常长段英语且位图覆盖充足 -> 稳定判 en 并跳过
    const goodEn = decide({
        text: 'This paragraph explains how modern browser extensions process web documents efficiently.',
        stats: makeStats({ letters: 75, latin: 75, wordCount: 11, latinWords: 11 }),
        scored: { script: 'latin', langs: LATIN_LANGS, logits: [16.0, 1.5, 1.0, 0.8, 0.7, 0.5] },
        vocab: { words: 0.72, grams: 0.92, frequent: 0.24 },
        policy: { to: 'en', sources: [] },
    });
    assert.equal(goodEn.lang, 'en');
    assert.equal(goodEn.send, false);
});

test('根因 7：calibrate.mjs CLI 硬拦截任何 sealed/ 盲测路径', () => {
    const cli = resolve(import.meta.dirname, 'calibrate.mjs');
    assert.throws(() => {
        execFileSync(process.execPath, [cli, '--scores', '.agents/out/language-v2/sealed/a/ui.jsonl'], {
            stdio: 'pipe',
        });
    }, /sealed/);
});

// ---------------------------------------------------------------------------
// 跨模块契约 #11：decideSegment 懒求值 + 零多余调用 + wordMaxGap 支持
// ---------------------------------------------------------------------------
test('契约 #11：decideSegment 对 unknown/ko/ja 零 scorer 调用，对短句零 bitset 调用', () => {
    let scorerCalls = 0;
    let bitsetCalls = 0;
    const scoreFn = () => { scorerCalls++; throw new Error('不应调用 scorer'); };
    const vocabFn = () => { bitsetCalls++; throw new Error('不应调用 bitset'); };

    const unk = decideSegment(makeStats({ letters: 30, foreignScript: 30 }), scoreFn, vocabFn, { to: 'en', sources: [] });
    assert.equal(unk.send, true);
    const ko = decideSegment(makeStats({ letters: 2, hangul: 2 }), scoreFn, vocabFn, { to: 'en', sources: [] });
    assert.equal(ko.lang, 'ko');
    const ja = decideSegment(makeStats({ letters: 6, kana: 4, han: 2 }), scoreFn, vocabFn, { to: 'en', sources: [] });
    assert.equal(ja.lang, 'ja');
    assert.equal(scorerCalls, 0);
    assert.equal(bitsetCalls, 0);

    // 短拉丁句子：调用 scorer 一次，但绝不调用 bitset
    const shortEn = decideSegment(
        makeStats({ letters: 16, latin: 16, wordCount: 3, latinWords: 3 }),
        () => { scorerCalls++; return { script: 'latin', langs: LATIN_LANGS, logits: [3.5, 0.2, 0.1, 0.0, 0.0, 0.0] }; },
        vocabFn,
        { to: 'en', sources: [] },
    );
    assert.equal(shortEn.lang, 'en');
    assert.equal(shortEn.send, false);
    assert.equal(scorerCalls, 1);
    assert.equal(bitsetCalls, 0);

    // wordMaxGap[6] 兼容（契约 #11 形式）
    const deRescued = decideSegment(
        makeStats({ letters: 48, latin: 48, wordCount: 8, latinWords: 8 }),
        {
            script: 'latin',
            langs: LATIN_LANGS,
            logits: [2.1, 0.1, 1.7, -0.2, 0.0, -0.3],
            wordMaxGap: [0.4, 0.1, 4.5, 0.0, 0.0, 0.0],
            wordStrongCount: [0, 0, 2, 0, 0, 0],
        },
        null,
        { to: 'en', sources: [] },
    );
    assert.equal(deRescued.lang, 'de');
    assert.equal(deRescued.send, true);
    assert.equal(deRescued.reason, 'send-max-evidence');

    // policy = null 作纯 identify
    const id = decideSegment(
        makeStats({ letters: 18, latin: 18, wordCount: 3, latinWords: 3 }),
        { script: 'latin', langs: LATIN_LANGS, logits: [0.2, 3.8, 0.1, 0.0, 0.0, 0.0] },
        null,
        null,
    );
    assert.equal(id.lang, 'fr');
});

// ---------------------------------------------------------------------------
// 复审回归：契约 #11 maxChars=160 封顶归一化 + 未知源语列表不误送确判语种
// ---------------------------------------------------------------------------
test('回归：1000 字母长段按 maxChars=160 封顶归一化，且平移不变不依赖原始 bestLogit 大小', () => {
    // 真实 v8.bin 经 L2+AdamW 训练后 en 长段 bestLogit 可为负数（p05=-1.31），但 margin 和位图充足
    const longEnNeg = decideSegment(
        makeStats({ letters: 1000, latin: 1000, wordCount: 160, latinWords: 160 }),
        { script: 'latin', langs: LATIN_LANGS, logits: [-1.31, -6.14, -7.2, -7.5, -8.0, -8.2] },
        { words: 0.55, grams: 0.90, frequent: 0.16 },
        { to: 'en', sources: [] },
    );
    assert.equal(longEnNeg.lang, 'en');
    assert.equal(longEnNeg.send, false);

    // de 长段（无位图复核分支）使用 normGap 判定
    const longDe = decideSegment(
        makeStats({ letters: 1000, latin: 1000, wordCount: 150, latinWords: 150 }),
        { script: 'latin', langs: LATIN_LANGS, logits: [-2.0, -2.5, 4.0, -3.0, -3.2, -3.5] },
        null,
        { to: 'de', sources: [] },
    );
    assert.equal(longDe.lang, 'de');
    assert.equal(longDe.send, false);

    // 俄语 1000 字母长段 + ruUnique >= 2 + 平移不变 normGap + 位图 trigram
    const longRu = decideSegment(
        makeStats({ letters: 1000, cyr: 1000, ruUnique: 8, ukUnique: 0, wordCount: 140 }),
        { script: 'cyrillic', langs: CYR_LANGS, logits: [-1.0, -9.5] },
        { words: 0.14, grams: 0.78 },
        { to: 'ru', sources: [] },
    );
    assert.equal(longRu.lang, 'ru');
    assert.equal(longRu.send, false);

    // allKnownSources 下 foreign-script（夹英文括注）/foreign-cyr（夹拉丁人名）/foreign-lat（sources 含 en/fr）均排除
    const laoWithEn = decideSegment(
        makeStats({ letters: 50, foreignScript: 45, latin: 5 }),
        null, null, { to: 'zh-Hans', sources: ['en', 'fr'] },
    );
    assert.equal(laoWithEn.send, false);
    assert.equal(laoWithEn.reason, 'foreign-script-excluded');

    const kkWithLat = decideSegment(
        makeStats({ letters: 60, cyr: 50, foreignCyr: 5, latin: 5 }),
        null, null, { to: 'zh-Hans', sources: ['ru', 'en'] },
    );
    assert.equal(kkWithLat.send, false);
    assert.equal(kkWithLat.reason, 'foreign-cyr-excluded');

    const plWithEnSrc = decideSegment(
        makeStats({ letters: 60, latin: 60, foreignLat: 5 }),
        null, null, { to: 'zh-Hans', sources: ['en', 'fr'] },
    );
    assert.equal(plWithEnSrc.send, false);
    assert.equal(plWithEnSrc.reason, 'foreign-lat-excluded');
});

test('回归：page/local/bestLang 与 to 三方一致时跳过短提示语（如 "提示。"）', () => {
    const res = decideSegment(
        makeStats({ letters: 2, han: 2 }),
        { script: 'han', langs: HAN_LANGS, logits: [0.58, 0.0] },
        null,
        { to: 'zh-Hans', sources: [], page: 'zh-Hans', local: 'zh-Hans' },
    );
    assert.equal(res.lang, 'zh-Hans');
    assert.equal(res.send, false);
    assert.equal(res.reason, 'skip-context-agree');

    // 若 local 不一致或专家指向其他语种，不触发快路径
    const disagree = decideSegment(
        makeStats({ letters: 2, han: 2 }),
        { script: 'han', langs: HAN_LANGS, logits: [0.0, 0.58] },
        null,
        { to: 'zh-Hans', sources: [], page: 'zh-Hans', local: 'zh-Hans' },
    );
    assert.equal(disagree.send, true);
});

test('回归：sources 含未知语种代码时，确判的 ko/ja 与长段已知语不被误送', () => {
    const policy = { to: 'en', sources: ['x-unknown-lang'] };

    // 明确韩语/日语不因 sources 含未知语种而误送
    const ko = decideSegment(makeStats({ letters: 6, hangul: 6 }), null, null, policy);
    assert.equal(ko.lang, 'ko');
    assert.equal(ko.send, false);

    const ja = decideSegment(makeStats({ letters: 8, kana: 5, han: 3 }), null, null, policy);
    assert.equal(ja.lang, 'ja');
    assert.equal(ja.send, false);

    // 已通过开放集复核的法语长段也不误送
    const longFr = decideSegment(
        makeStats({ letters: 120, latin: 120, wordCount: 20, latinWords: 20 }),
        { script: 'latin', langs: LATIN_LANGS, logits: [1.0, 22.0, 0.8, 0.5, 0.4, 0.3] },
        { words: 0.70, grams: 0.90, frequent: 0.22 },
        policy,
    );
    assert.equal(longFr.lang, 'fr');
    assert.equal(longFr.send, false);

    // 短拉丁句仍保守兜底（未知语种可能共拉丁字系）
    const shortFr = decideSegment(
        makeStats({ letters: 14, latin: 14, wordCount: 3, latinWords: 3 }),
        { script: 'latin', langs: LATIN_LANGS, logits: [0.2, 3.0, 0.1, 0.0, 0.0, 0.0] },
        null,
        policy,
    );
    assert.equal(shortFr.send, true);
    assert.equal(shortFr.reason, 'unknown-source-list');
});
