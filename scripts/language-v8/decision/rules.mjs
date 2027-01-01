// language-v8 决策层纯函数规则模块。
// 覆盖 7 大根因：
// 1. 跨字系隔离（绝不让非拉丁/西里尔/汉字跨字系竞争）
// 2. 分字系温度校准（Temperature Scaling）+ 按长度平滑的后验概率/动作分差
// 3. 韩语 hangul >= 1（无大量假名/西里尔/汉字竞争且 hangul * 3 >= latin）
// 4. 俄语/乌语长段判据（独特字母 + 非俄乌西里尔/借字拦截 + 校准位图覆盖）
// 5. CJK 夹杂 4+ 拉丁专名保护（han * 3 >= latin，排除粤语与长段文言文）
// 6. 局部强证据（Max-Evidence）融合，防止通用词前缀稀释
// 7. 开放集（unknown）拦截（foreignScript / foreignLat / foreignCyr + 借字 + 位图复核）

export const ALL_LANGS = Object.freeze([
    'zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk',
]);
export const LATIN_LANGS = Object.freeze(['en', 'fr', 'de', 'es', 'it', 'pt']);
export const CYR_LANGS = Object.freeze(['ru', 'uk']);
export const HAN_LANGS = Object.freeze(['zh-Hans', 'ja']);

export const SCRIPT_EXPERT_LANGS = Object.freeze({
    latin: LATIN_LANGS,
    cyrillic: CYR_LANGS,
    han: HAN_LANGS,
});

const KNOWN_LANG_SET = new Set(ALL_LANGS);

// 粤语高频独有字码点（包含增补平面 𠵱 U+20D71）
const CANTONESE_CODEPOINTS = new Set(
    Array.from('嘅咗嚟啲咁唔佢冇喺哋嗰嘢俾睇乜嗮𠵱', ch => ch.codePointAt(0)),
);
// 现代白话常用字（用于排除将现代中文误判为文言文）
const MODERN_ZH_CODEPOINTS = new Set(
    Array.from('的这這個了们們该区与还达并从对时现为将', ch => ch.codePointAt(0)),
);
// 文言虚词（仅在较长文本且无现代白话字时触发）
const CLASSICAL_ZH_CODEPOINTS = new Set(
    Array.from('曰矣焉兮遂乃蓋昔朕之其者也', ch => ch.codePointAt(0)),
);
// 奥塞梯/楚瓦什/科米等非俄乌西里尔语言常用的拉丁变音/西里尔借字（æ ă ĕ ç ö ӧ ӫ ӝ ӟ）
const CYR_HOMOGLYPH_CODEPOINTS = new Set(
    Array.from('æÆăĂĕĔçÇöÖӧӦ', ch => ch.codePointAt(0)),
);

// 西班牙语/葡萄牙语/意大利语合法序数符号 º (0x00BA) / ª (0x00AA)，绝不应视为外语拉丁字母
export const ALLOWED_LATIN_ORDINALS = new Set([0x00AA, 0x00BA]);

// 默认分字系校准参数（可通过 calibrate.mjs 生成的 calibrated.json 覆盖）
export const DEFAULT_PARAMS = Object.freeze({
    version: 1,
    temperature: Object.freeze({
        latin: 1.0,
        cyrillic: 1.0,
        han: 1.0,
    }),
    latin: Object.freeze({
        minProbSkip: 0.72,       // 短句跳过所需的校准后概率下限（保守防漏译）
        shortGapTarget: 3.0,     // 短句跳过目标语的基准分差
        shortGapSource: 1.6,     // 短句排除范围外源语的基准分差
        longGapTarget: 0.0,      // 长段（n >= longMinLen）目标语分差
        longGapSource: 0.0,      // 长段范围外源语分差
        refLen: 8,               // 长度平滑基准字母数 sqrt(refLen / max(refLen, n))
        longMinLen: 60,          // 长段落阈值
        maxChars: 160,           // 对齐契约 #11 的 scorer 特征长度封顶
        localBonus: 0.15,        // 同字系 local 弱先验
        pageBonus: 0.08,         // 同字系 page 弱先验
        maxEvidenceWeight: 0.45, // 词级最强证据融合权重
        maxEvidenceMinGap: 1.6,  // 词级强证据生效所需的词级优势下限
        maxEvidenceMaxCap: 6.0,  // 词级证据融合上限，防止单噪词压倒整句
        maxEvidenceMinWords: 4,  // 仅对 >= 4 词的拉丁短语启用强证据融合
        openMinGap: 0.25,        // 长段开放集最低平移不变分差 margin / sqrt(min(n, maxChars))（en/fr）
        openMinGapOther: 0.35,   // 无位图的 de/es/it/pt 长段最低平移不变分差
        vocabMinSum: 1.38,       // 位图复核 words + grams 阈值（en/fr，65536-bit 位图）
        vocabMinGrams: 0.86,     // 位图复核 trigram 命中率下限
        vocabMinWords: 0.44,     // 位图复核 word 命中率下限
        vocabMinFrequent: 0.12,  // 高频词下限（可选字段）
        vocabPossibleSum: 1.15,  // 弱证据 words + grams 下限
        vocabPossibleGap: 0.20,  // 弱证据最低分差
    }),
    cyrillic: Object.freeze({
        minProbSkip: 0.70,
        shortGapTarget: 2.0,
        shortGapSource: 1.1,
        longGapTarget: 0.0,
        longGapSource: 0.0,
        refLen: 8,
        longMinLen: 60,
        maxChars: 160,           // 对齐契约 #11 的 scorer 特征长度封顶
        localBonus: 0.15,
        pageBonus: 0.08,
        uniqueBonus: 1.4,        // ы/э/ъ/ё vs і/ї/є/ґ 独有字母权重
        uniqueCap: 3,            // 独有字母加分计数封顶
        openMinGap: 0.45,        // 长段西里尔最低平移不变分差
        vocabMinSum: 0.98,       // 65536-bit 位图复核 words + grams 阈值（ru）
        vocabMinGrams: 0.76,
        vocabMinWords: 0.12,
        vocabStrongRuGrams: 0.70,
        vocabPossibleGrams: 0.60,
    }),
    han: Object.freeze({
        minProbSkip: 0.70,
        shortGapTarget: 1.8,
        shortGapSource: 1.1,
        longGapTarget: 0.0,
        longGapSource: 0.0,
        refLen: 4,
        longMinLen: 40,
        localBonus: 0.15,
        pageBonus: 0.08,
        cjkLatinWeight: 3,       // han * 3 >= latin 保护夹杂 4+ 拉丁词专名的中文主句
        classicalMinHan: 20,     // 仅长文本判文言文，避免 UI 中的“其他/其它”误伤
    }),
    foreign: Object.freeze({
        scriptRatio: 0.10,       // 非已知字系占比 >= 10%
        shortMaxLetters: 20,     // 短文本出现任意非已知字系/非俄乌西里尔即拦
        latinRatio: 0.02,        // 拉丁扩展非 6 语字母占比阈值（且 >= latinMinCount）
        latinMinCount: 2,
        cyrMaxExtra: 1,          // 长段西里尔允许的偶发借字上限
        cyrHomoglyphCheck: true, // 拦截西里尔词内混杂的 æ/ă/ĕ/ç/ö/ӧ
    }),
});

/**
 * 合并外部校准参数与默认参数（浅两层合并，纯函数）。
 */
export function mergeParams(overrides) {
    if (!overrides) return DEFAULT_PARAMS;
    return {
        version: overrides.version ?? DEFAULT_PARAMS.version,
        temperature: { ...DEFAULT_PARAMS.temperature, ...overrides.temperature },
        latin: { ...DEFAULT_PARAMS.latin, ...overrides.latin },
        cyrillic: { ...DEFAULT_PARAMS.cyrillic, ...overrides.cyrillic },
        han: { ...DEFAULT_PARAMS.han, ...overrides.han },
        foreign: { ...DEFAULT_PARAMS.foreign, ...overrides.foreign },
    };
}

/**
 * 判断某已识别语种在当前用户策略下是否应送译。
 */
export function shouldTranslate(lang, policy) {
    if (!policy) return true;
    const { to, sources } = policy;
    if (lang === to) return false;
    return !sources || sources.length === 0 || sources.includes(lang);
}

/**
 * 原文列表是否包含 11 语之外的语言（此时不得凭弱证据或未知语言排除送译）。
 */
export function hasUnknownSource(sources) {
    if (!sources || sources.length === 0) return false;
    for (let i = 0; i < sources.length; i++) {
        if (!KNOWN_LANG_SET.has(sources[i])) return true;
    }
    return false;
}

/**
 * 弱证据或未知语言时的送译决策。
 */
export function sendWeak(possible, policy) {
    if (!policy || !policy.sources || policy.sources.length === 0) return true;
    if (possible && policy.sources.includes(possible)) return true;
    return hasUnknownSource(policy.sources);
}

/**
 * 判断码点是否为西里尔字母（基本区与常见扩展区，零正则）。
 */
function isCyrillicCodePoint(cp) {
    return (cp >= 0x0400 && cp <= 0x052F) ||
        (cp >= 0x2DE0 && cp <= 0x2DFF) ||
        (cp >= 0xA640 && cp <= 0xA69F);
}

/**
 * 单趟 charCodeAt/codePointAt 扫描文本辅助特征（仅在 scanner 未预计算对应布尔字段时调用，零正则）。
 */
export function scanTextHints(text, needCjk, needCyrHomo) {
    let hasCantonese = false;
    let hasModernZh = false;
    let hasClassicalZh = false;
    let cyrHomoglyphAdjacent = false;
    let cyrHomoglyphCount = 0;

    if (!text || (!needCjk && !needCyrHomo)) {
        return { hasCantonese, hasModernZh, hasClassicalZh, cyrHomoglyph: false };
    }

    const len = text.length;
    let prevCyr = false;
    for (let i = 0; i < len; ) {
        const cp = text.codePointAt(i);
        const step = cp > 0xFFFF ? 2 : 1;
        if (needCjk) {
            if (!hasCantonese && CANTONESE_CODEPOINTS.has(cp)) hasCantonese = true;
            if (!hasModernZh && MODERN_ZH_CODEPOINTS.has(cp)) hasModernZh = true;
            if (!hasClassicalZh && CLASSICAL_ZH_CODEPOINTS.has(cp)) hasClassicalZh = true;
        }
        const curCyr = needCyrHomo && isCyrillicCodePoint(cp);
        if (needCyrHomo && CYR_HOMOGLYPH_CODEPOINTS.has(cp)) {
            cyrHomoglyphCount++;
            if (prevCyr) {
                cyrHomoglyphAdjacent = true;
            } else if (i + step < len) {
                const nextCp = text.codePointAt(i + step);
                if (isCyrillicCodePoint(nextCp)) cyrHomoglyphAdjacent = true;
            }
        }
        prevCyr = curCyr;
        i += step;
    }

    return {
        hasCantonese,
        hasModernZh,
        hasClassicalZh,
        cyrHomoglyph: cyrHomoglyphAdjacent || cyrHomoglyphCount >= 2,
    };
}

/**
 * 紧凑参考文献检测（仅在长段 en/fr 且 vocab.words < 0.54 时按需调用）。
 */
export function looksLikeBibliography(text) {
    if (!text || text.length < 40) return false;
    return /\b(?:1[5-9]|20)\d{2}[a-z]?\b/.test(text) &&
        /\p{Lu}[\p{L}-]+,\s+\p{Lu}\b|\b\p{Lu}\.\s|\bet al[. ]/u.test(text);
}

/**
 * 根因 7：开放集未知文字/变音符/借字零成本拦截。
 */
export function checkForeignMarkers(stats, text, policy, params, hints) {
    const f = params.foreign;
    const n = stats.letters || 0;
    if (n === 0) return null;

    const latin = stats.latin || 0;
    const cyr = stats.cyr || 0;
    const han = stats.han || 0;
    const kana = stats.kana || 0;
    const hangul = stats.hangul || 0;
    const foreignScript = stats.foreignScript || 0;
    const foreignLat = stats.foreignLat || 0;
    const foreignCyr = stats.foreignCyr || 0;
    const sources = policy?.sources;
    const allKnownSources = Boolean(sources && sources.length > 0 && !hasUnknownSource(sources));

    // 1) 非 11 语文字体系（阿拉伯/印度/希腊/泰文/希伯来/格鲁吉亚等）
    if (foreignScript > 0 && (foreignScript >= n * f.scriptRatio || n < f.shortMaxLetters)) {
        // 用户明确限定源语全部在 11 语内时，即便偶有括号英文词也直接排除
        return {
            lang: undefined,
            send: !allKnownSources,
            confidence: 0,
            reason: allKnownSources ? 'foreign-script-excluded' : 'foreign-script',
        };
    }

    // 2) 非俄乌西里尔字母（白俄 ў、塞尔维亚 љ/њ、保加利亚/哈萨克/蒙古等）
    if (cyr > 0 && foreignCyr > 0) {
        const limit = Math.min(2, Math.ceil(cyr * 0.05));
        if (cyr < f.shortMaxLetters || foreignCyr >= limit || foreignCyr > f.cyrMaxExtra) {
            return {
                lang: undefined,
                send: !allKnownSources,
                confidence: 0,
                reason: allKnownSources ? 'foreign-cyr-excluded' : 'foreign-cyr',
            };
        }
    }

    // 3) 西里尔主文本中的拉丁变音/西里尔借字（拦截 oss æ、chv ă/ĕ/ç、koi/kom ö/ӧ）
    if (f.cyrHomoglyphCheck && cyr * 2 >= n && n >= 15) {
        const hasHomo = stats.cyrHomoglyph ?? hints?.cyrHomoglyph ?? false;
        if (hasHomo) {
            return {
                lang: undefined,
                send: !allKnownSources,
                confidence: 0,
                reason: allKnownSources ? 'foreign-cyr-homoglyph-excluded' : 'foreign-cyr-homoglyph',
            };
        }
    }

    // 4) 非 6 拉丁语扩展变音符（波兰 ł/ą/ę、捷克 č/ř/ě、土耳其 ğ/ş/ı、越南 ơ/ư/đ 等）
    if (foreignLat > 0 && latin * 2 >= n) {
        const shortHit = n < f.shortMaxLetters && foreignLat >= 1;
        const longHit = foreignLat >= f.latinMinCount && foreignLat >= latin * f.latinRatio;
        if (shortHit || longHit) {
            return {
                lang: undefined,
                send: !allKnownSources,
                confidence: 0,
                reason: allKnownSources ? 'foreign-lat-excluded' : 'foreign-lat',
            };
        }
    }

    return null;
}

/**
 * 判断纯字系直判语种（根因 3：hangul >= 1；根因 5：假名与夹杂 4+ 拉丁专名的 Han）。
 * 返回：
 *  - { lang: 'ko'|'ja'|'zh-Hans', reason } 确定语种
 *  - { route: 'han', reason } 进入 Han 2-way 专家（zh-Hans vs ja）
 *  - { unknown: true, possible?, reason } 排除（如粤语/长段文言文）
 *  - null 不做字系直判，继续走统计专家
 */
export function detectScriptRule(stats, hints, params) {
    const n = stats.letters || 0;
    if (n === 0) return null;

    const latin = stats.latin || 0;
    const cyr = stats.cyr || 0;
    const han = stats.han || 0;
    const kana = stats.kana || 0;
    const hangul = stats.hangul || 0;
    const hanCfg = params.han;

    // 根因 3：谚文全球仅韩语使用，hangul >= 1 且无大量假名/西里尔/汉字竞争即判 ko；
    // 短 UI 常含英文 API/许可名（如 "Vulkan API 버전"），无其它字系且拉丁字母 <= 24 时直接判 ko
    const shortHangulUi = kana === 0 && cyr === 0 && han === 0 && latin <= 24;
    if (hangul >= 1 &&
        hangul >= kana &&
        hangul > cyr &&
        (hangul * 3 >= latin || shortHangulUi) &&
        (han < 10 || hangul * 10 >= han)) {
        return { lang: 'ko', reason: 'script-hangul' };
    }

    // 日文假名（保护含拉丁专名的日文句子，同时避免少量假名出现在长拉丁/西里尔文中误判）
    if (kana >= 2 && cyr === 0 && hangul <= kana && (kana + han) * hanCfg.cjkLatinWeight >= latin) {
        if (kana >= Math.max(2, han * 0.15) || han === 0) {
            return { lang: 'ja', reason: 'script-kana' };
        }
    }

    // 根因 5：按信息密度权重 han * 3 >= latin 保护夹杂 4+ 拉丁专名的中文主句（替代硬编码 words <= 3）
    if (han >= 2 && kana < 2 && hangul === 0 && cyr === 0 && han * hanCfg.cjkLatinWeight >= latin) {
        const hasCantonese = stats.hasCantonese ?? hints?.hasCantonese ?? false;
        if (hasCantonese) {
            return { unknown: true, reason: 'cantonese-excluded' };
        }
        const hasModernZh = stats.hasModernZh ?? hints?.hasModernZh ?? false;
        const hasClassicalZh = stats.hasClassicalZh ?? hints?.hasClassicalZh ?? false;
        // 仅在较长文本且无现代白话字时判文言文，避免误杀 UI 的“其他应用/其它”
        if (han >= hanCfg.classicalMinHan && !hasModernZh && hasClassicalZh) {
            return { unknown: true, possible: 'zh-Hans', reason: 'classical-zh-weak' };
        }
        return { route: 'han', reason: 'script-han-dominant' };
    }

    // 少于 2 个汉字但纯汉字且无其它字系（如单字按钮“关/开/确”）
    if (han === 1 && kana === 0 && hangul === 0 && cyr === 0 && latin === 0) {
        return { lang: 'zh-Hans', reason: 'script-han-single' };
    }

    // 主字系路由
    if (cyr * 2 >= n) return { route: 'cyrillic', reason: 'route-cyrillic' };
    if (han + kana > 0 && (han + kana) * hanCfg.cjkLatinWeight >= latin && cyr === 0) {
        if (kana >= 1 && (han === 0 || kana >= han * 0.15)) {
            return { lang: 'ja', reason: 'script-kana-short' };
        }
        if (han >= 2) {
            const hasCantonese = stats.hasCantonese ?? hints?.hasCantonese ?? false;
            if (hasCantonese) return { unknown: true, reason: 'cantonese-excluded' };
            const hasModernZh = stats.hasModernZh ?? hints?.hasModernZh ?? false;
            const hasClassicalZh = stats.hasClassicalZh ?? hints?.hasClassicalZh ?? false;
            if (han >= hanCfg.classicalMinHan && !hasModernZh && hasClassicalZh) {
                return { unknown: true, possible: 'zh-Hans', reason: 'classical-zh-weak' };
            }
        }
        return { route: 'han', reason: 'route-han' };
    }
    if (latin > 0) return { route: 'latin', reason: 'route-latin' };
    return null;
}

// 零分配内部工作缓冲（仅同步热路径使用，不对外暴露引用）
const SCRATCH_LAT_LOGITS = new Float64Array(6);
const SCRATCH_LAT_PROBS = new Float64Array(6);
const SCRATCH_BIN_LOGITS = new Float64Array(2);
const SCRATCH_BIN_PROBS = new Float64Array(2);

/**
 * 温度缩放 softmax（写入目标缓冲，零分配）。
 */
function softmaxInto(logits, len, temperature, out) {
    const T = temperature > 0.05 ? temperature : 1.0;
    let maxVal = -Infinity;
    for (let i = 0; i < len; i++) {
        const v = logits[i] / T;
        if (v > maxVal) maxVal = v;
    }
    let sum = 0;
    for (let i = 0; i < len; i++) {
        const e = Math.exp(logits[i] / T - maxVal);
        out[i] = e;
        sum += e;
    }
    const inv = sum > 0 ? 1 / sum : 1 / len;
    for (let i = 0; i < len; i++) out[i] *= inv;
}

/**
 * 温度缩放 softmax（数值稳定，返回新数组供外部/校准脚本使用）。
 */
export function calibratedSoftmax(logits, temperature) {
    const out = new Array(logits.length);
    softmaxInto(logits, logits.length, temperature, out);
    return out;
}

/**
 * 根因 1：严格按字系将 logits 抽取到目标缓冲区（绝不让跨字系语言参与竞争）。
 */
function extractScriptLogitsInto(scored, script, out) {
    const targetLangs = SCRIPT_EXPERT_LANGS[script];
    if (!targetLangs || !scored || !scored.logits) return null;

    const srcLangs = scored.langs || (scored.logits.length === ALL_LANGS.length ? ALL_LANGS : targetLangs);
    let found = 0;
    for (let i = 0; i < targetLangs.length; i++) {
        const lang = targetLangs[i];
        let idx = -1;
        for (let j = 0; j < srcLangs.length; j++) {
            if (srcLangs[j] === lang) { idx = j; break; }
        }
        if (idx >= 0 && idx < scored.logits.length) {
            out[i] = Number(scored.logits[idx]);
            found++;
        } else {
            out[i] = 0;
        }
    }
    return found > 0 ? targetLangs : null;
}

/**
 * 根因 1：严格按字系抽取隔离后的 logits 数组（绝不让跨字系语言参与竞争）。
 * 若上游传入窄专家 logits（如 Latin 6 类），直接拷贝；
 * 若上游传入 11 类 logits，仅抽取目标字系专家对应的语言子集。
 */
export function extractScriptLogits(scored, script) {
    const targetLangs = SCRIPT_EXPERT_LANGS[script];
    if (!targetLangs) return null;
    const out = new Array(targetLangs.length);
    const langs = extractScriptLogitsInto(scored, script, out);
    return langs ? { langs, logits: out } : null;
}

/**
 * 计算按长度平滑的动作分差门槛。
 */
export function smoothGapThreshold(n, cfg, isTargetSkip) {
    if (n >= cfg.longMinLen) {
        return isTargetSkip ? cfg.longGapTarget : cfg.longGapSource;
    }
    const base = isTargetSkip ? cfg.shortGapTarget : cfg.shortGapSource;
    const scale = Math.sqrt(cfg.refLen / Math.max(cfg.refLen, n));
    return base * scale;
}

/**
 * 按需获取位图词表覆盖度（支持对象直传或延迟查询函数）。
 */
function resolveVocab(vocab, lang) {
    if (!vocab) return null;
    if (typeof vocab === 'function') return vocab(lang) || null;
    return vocab;
}

/**
 * 从 scorer 输出中提取局部词级最强证据（兼容 maxWordLang/wordEvidenceGap 与 wordMaxGap[6]）。
 */
function resolveMaxWordEvidence(scored, langs) {
    if (!scored) return null;
    if (scored.maxWordLang && Number(scored.wordEvidenceGap || 0) > 0) {
        const idx = langs.indexOf(scored.maxWordLang);
        if (idx >= 0) return { idx, gap: Number(scored.wordEvidenceGap) };
    }
    const wordMaxGap = scored.wordMaxGap;
    if (wordMaxGap && wordMaxGap.length >= langs.length) {
        let bestIdx = -1;
        let bestGap = 0;
        let secondGap = 0;
        for (let i = 0; i < langs.length; i++) {
            const g = Number(wordMaxGap[i] || 0);
            if (g > bestGap) {
                secondGap = bestGap;
                bestGap = g;
                bestIdx = i;
            } else if (g > secondGap) {
                secondGap = g;
            }
        }
        // 当某一语种的词级最强分差显著高于其余语种时才生效
        const advantage = bestGap - secondGap * 0.5;
        if (bestIdx >= 0 && advantage > 0) {
            return { idx: bestIdx, gap: advantage };
        }
    }
    return null;
}

/**
 * 对齐跨模块契约 #11 的决策层零分配懒求值入口。
 *
 * @param {object} stats scanner 统计结果
 * @param {object|Function|null|undefined} scoredOrFn ScoreResult 或懒求值回调 (script) => ScoreResult
 * @param {object|Function|null|undefined} vocabOrFn  VocabProfile 或懒求值回调 (lang) => VocabProfile|null
 * @param {object|null|undefined} policy 用户偏好 { to, sources?, page?, local? }；为 null/undefined 时作纯 identify
 * @param {object} [params=DEFAULT_PARAMS] 校准参数（如 calibrated.json）
 * @param {string} [rawSlice] 可选原文切片（仅用于补充 CJK/借字特征或长段参考文献复核）
 * @param {boolean} [checkReferences=true] 是否启用长段参考文献拦截
 * @returns {{ lang: string|undefined, possible?: string, send: boolean, confidence: number, reason: string }}
 */
export function decideSegment(
    stats,
    scoredOrFn,
    vocabOrFn,
    policy,
    params = DEFAULT_PARAMS,
    rawSlice,
    checkReferences = true,
) {
    const n = stats?.letters || 0;
    if (n === 0) {
        return { lang: undefined, send: false, confidence: 0, reason: 'empty' };
    }

    const needCjkHints = (stats.han || 0) >= 2 &&
        (stats.hasCantonese === undefined || stats.hasClassicalZh === undefined || stats.hasModernZh === undefined);
    const needCyrHomo = params.foreign.cyrHomoglyphCheck &&
        (stats.cyr || 0) * 2 >= n && n >= 15 &&
        stats.cyrHomoglyph === undefined;
    const hints = (rawSlice && (needCjkHints || needCyrHomo))
        ? scanTextHints(rawSlice, needCjkHints, needCyrHomo)
        : null;

    // 第一步：零成本 Unicode 未知文字/扩展字母/西里尔借字拦截（根因 7，零 scorer 调用）
    const foreignVerdict = checkForeignMarkers(stats, rawSlice, policy, params, hints);
    if (foreignVerdict) return foreignVerdict;

    // 第二步：字系强规则直判与专家路由（根因 3 / 5，ko/ja/粤语/文言文零 scorer 调用）
    const scriptVerdict = detectScriptRule(stats, hints, params);
    if (!scriptVerdict) {
        return { lang: undefined, send: sendWeak(undefined, policy), confidence: 0, reason: 'no-script' };
    }
    if (scriptVerdict.unknown) {
        return {
            lang: undefined,
            possible: scriptVerdict.possible,
            send: sendWeak(scriptVerdict.possible, policy),
            confidence: 0,
            reason: scriptVerdict.reason,
        };
    }
    if (scriptVerdict.lang) {
        const lang = scriptVerdict.lang;
        // 纯字系确判语种（ko/ja/zh-Hans）直接遵循用户策略，不因 sources 含未知语种而误送
        const send = policy ? shouldTranslate(lang, policy) : true;
        return { lang, send, confidence: 1, reason: scriptVerdict.reason };
    }

    const script = scriptVerdict.route;
    const cfg = params[script];
    const temperature = params.temperature[script] ?? 1.0;

    // 懒求值调用对应字系的 scorer
    const scored = typeof scoredOrFn === 'function' ? scoredOrFn(script) : scoredOrFn;

    // 第三步：按字系严格隔离抽取专家 logits 到固定缓冲（根因 1，零分配）
    const logits = script === 'latin' ? SCRATCH_LAT_LOGITS : SCRATCH_BIN_LOGITS;
    const probs = script === 'latin' ? SCRATCH_LAT_PROBS : SCRATCH_BIN_PROBS;
    const langs = extractScriptLogitsInto(scored, script, logits);
    if (!langs) {
        // Han 专家缺失且无假名/粤语/文言文时，按纯汉字主句兜底为 zh-Hans
        if (script === 'han' && (stats.kana || 0) === 0) {
            const lang = 'zh-Hans';
            return {
                lang,
                send: policy ? shouldTranslate(lang, policy) : true,
                confidence: 0.9,
                reason: 'han-fallback-zh',
            };
        }
        return { lang: undefined, send: sendWeak(undefined, policy), confidence: 0, reason: 'no-scorer-logits' };
    }

    const m = langs.length;

    // 应用同字系弱上下文先验（严禁跨字系注入先验）
    if (policy) {
        for (let i = 0; i < m; i++) {
            if (langs[i] === policy.page) logits[i] += cfg.pageBonus;
            if (langs[i] === policy.local) logits[i] += cfg.localBonus;
        }
    }

    // 根因 4：西里尔专家结合俄/乌独有字母（ы/э/ъ/ё vs і/ї/є/ґ）加强区分
    const ruUnique = stats.ruUnique || 0;
    const ukUnique = stats.ukUnique || 0;
    if (script === 'cyrillic') {
        const ruIdx = langs.indexOf('ru');
        const ukIdx = langs.indexOf('uk');
        if (ukIdx >= 0 && ukUnique > 0 && (ruUnique === 0 || ukUnique >= ruUnique * 2)) {
            logits[ukIdx] += cfg.uniqueBonus * Math.min(ukUnique, cfg.uniqueCap);
        } else if (ruIdx >= 0 && ruUnique > 0 && ukUnique === 0) {
            logits[ruIdx] += cfg.uniqueBonus * Math.min(ruUnique, cfg.uniqueCap);
        }
    }

    // 根因 6：局部词级最强证据（Max-Evidence）融合，避免通用词前缀稀释
    let usedMaxEvidence = false;
    if (script === 'latin' && scored) {
        const wordCount = stats.latinWords ?? stats.wordCount ?? 0;
        if (wordCount >= cfg.maxEvidenceMinWords) {
            const ev = resolveMaxWordEvidence(scored, langs);
            if (ev && ev.gap >= cfg.maxEvidenceMinGap) {
                let b1 = -Infinity, b2 = -Infinity;
                for (let i = 0; i < m; i++) {
                    if (logits[i] > b1) { b2 = b1; b1 = logits[i]; }
                    else if (logits[i] > b2) b2 = logits[i];
                }
                const baseGap = b1 - b2;
                // 当均值池化分差较小时按权重平滑注入强词证据；分差已非常清晰时自然衰减
                const attenuation = 1 / (1 + Math.max(0, baseGap - 1));
                const boost = cfg.maxEvidenceWeight * Math.min(ev.gap, cfg.maxEvidenceMaxCap) * attenuation;
                logits[ev.idx] += boost;
                usedMaxEvidence = boost > 0.05;
            }
        }
    }

    // 计算当前字系内部 top-1 / top-2
    let bestIdx = 0;
    let secondVal = -Infinity;
    for (let i = 1; i < m; i++) {
        if (logits[i] > logits[bestIdx]) bestIdx = i;
    }
    for (let i = 0; i < m; i++) {
        if (i !== bestIdx && logits[i] > secondVal) secondVal = logits[i];
    }
    const bestLang = langs[bestIdx];
    const bestLogit = logits[bestIdx];
    const margin = Number.isFinite(secondVal) ? bestLogit - secondVal : bestLogit;

    // 温度缩放校准概率（零分配）
    softmaxInto(logits, m, temperature, probs);
    const bestProb = probs[bestIdx];

    // 第四步：长段落开放集与位图复核（根因 4 / 7，短句零 bitset 调用）
    // 对齐契约 #11：scorer 特征在 maxChars (160) 封顶，并改用平移不变的 normGap = margin / scale
    const isLong = n >= cfg.longMinLen;
    if (isLong && script === 'cyrillic') {
        const cyrN = Math.min(stats.cyr || n, scored?.scoredChars ?? cfg.maxChars ?? 160);
        const scale = Math.sqrt(Math.max(1, cyrN));
        const normGap = margin / scale;

        // 乌克兰语正字法独有字母极强，且无 foreignCyr/借字干扰时无需词表二次误杀
        const strongUk = bestLang === 'uk' && ukUnique >= 2 && ukUnique >= ruUnique * 2;
        if (!strongUk) {
            const profile = resolveVocab(vocabOrFn, bestLang);
            if (profile) {
                const words = profile.words || 0;
                const grams = profile.grams || 0;
                const sum = words + grams;
                const strongRuOrth = bestLang === 'ru' && ruUnique >= 2 && ukUnique === 0 &&
                    normGap >= cfg.openMinGap && grams >= (cfg.vocabStrongRuGrams ?? 0.70);
                const passVocab = normGap >= cfg.openMinGap &&
                    sum >= cfg.vocabMinSum &&
                    grams >= cfg.vocabMinGrams &&
                    words >= cfg.vocabMinWords;
                if (!passVocab && !strongRuOrth) {
                    const possible = (normGap > 0.25 && grams > cfg.vocabPossibleGrams) ? bestLang : undefined;
                    return {
                        lang: undefined,
                        possible,
                        send: sendWeak(possible, policy),
                        confidence: bestProb,
                        reason: 'cyr-open-set-reject',
                    };
                }
            } else if (bestLang === 'ru' && ruUnique === 0 && normGap < cfg.openMinGap) {
                return {
                    lang: undefined,
                    possible: bestLang,
                    send: sendWeak(bestLang, policy),
                    confidence: bestProb,
                    reason: 'cyr-low-strength-reject',
                };
            }
        }
    } else if (isLong && script === 'latin') {
        const latN = Math.min(stats.latin || n, scored?.scoredChars ?? cfg.maxChars ?? 160);
        const scale = Math.sqrt(Math.max(1, latN));
        const normGap = margin / scale;
        const profile = (bestLang === 'en' || bestLang === 'fr') ? resolveVocab(vocabOrFn, bestLang) : null;

        if (profile) {
            const words = profile.words || 0;
            const grams = profile.grams || 0;
            const frequent = profile.frequent;
            const citation = checkReferences && words < 0.54 && rawSlice ? looksLikeBibliography(rawSlice) : false;
            const freqOk = frequent === undefined || frequent >= cfg.vocabMinFrequent;
            const passVocab = !citation &&
                normGap >= cfg.openMinGap &&
                (words + grams) >= cfg.vocabMinSum &&
                grams >= cfg.vocabMinGrams &&
                words >= (cfg.vocabMinWords ?? 0) &&
                freqOk;
            if (!passVocab) {
                const possible = (normGap >= (cfg.vocabPossibleGap ?? 0.20) && words + grams >= cfg.vocabPossibleSum)
                    ? bestLang
                    : undefined;
                return {
                    lang: undefined,
                    possible,
                    send: sendWeak(possible, policy),
                    confidence: bestProb,
                    reason: citation ? 'latin-bibliography-reject' : 'latin-open-set-reject',
                };
            }
        } else if (normGap < (cfg.openMinGapOther ?? 0.35)) {
            return {
                lang: undefined,
                send: sendWeak(undefined, policy),
                confidence: bestProb,
                reason: 'latin-low-strength-reject',
            };
        }
    }

    // 未传策略时仅做单语诊断 identify()
    if (!policy) {
        return {
            lang: bestLang,
            send: true,
            confidence: bestProb,
            reason: usedMaxEvidence ? 'identify-max-evidence' : 'identify',
        };
    }

    // 第五步：同字系内动作概率与分差决策（根因 1 / 2）
    // 仅对未经开放集确判的短句保留未知源语列表兜底，长段确判后严格遵循 shouldTranslate
    if (!isLong && hasUnknownSource(policy.sources) && bestLang !== policy.to) {
        return {
            lang: bestLang,
            send: true,
            confidence: bestProb,
            reason: 'unknown-source-list',
        };
    }

    let sendMax = -Infinity;
    let skipMax = -Infinity;
    let pSkip = 0;
    let pSend = 0;
    for (let i = 0; i < m; i++) {
        if (shouldTranslate(langs[i], policy)) {
            if (logits[i] > sendMax) sendMax = logits[i];
            pSend += probs[i];
        } else {
            if (logits[i] > skipMax) skipMax = logits[i];
            pSkip += probs[i];
        }
    }

    // 当前字系内全部语种都需要送译（如 to='zh-Hans' 且纯拉丁文本）
    if (!Number.isFinite(skipMax)) {
        return {
            lang: bestLang,
            send: true,
            confidence: pSend,
            reason: 'all-script-send',
        };
    }
    // 当前字系内全部语种均应跳过（如 to='en', sources=['zh-Hans'] 且已过开放集校验）
    if (!Number.isFinite(sendMax)) {
        return {
            lang: bestLang,
            send: false,
            confidence: pSkip,
            reason: 'all-script-skip',
        };
    }

    // 页面语种、局部声明与文本专家三方一致时，直接跳过短提示语（如 "提示。"）
    if (policy.page === policy.to && policy.local === policy.to && bestLang === policy.to && n >= 2) {
        if (margin >= 0.4 || pSkip >= 0.65) {
            return {
                lang: bestLang,
                send: false,
                confidence: pSkip,
                reason: 'skip-context-agree',
            };
        }
    }

    const actionGap = skipMax - sendMax;
    const isTargetSkip = policy.to === bestLang || (langs.includes(policy.to) && logits[langs.indexOf(policy.to)] >= skipMax);
    const minGap = smoothGapThreshold(n, cfg, isTargetSkip);

    // 长段直接看校准后的动作分差；短段同时要求分差与校准后跳过概率均达标
    const shouldSkip = isLong
        ? actionGap > minGap
        : (actionGap > minGap && pSkip >= cfg.minProbSkip);

    return {
        lang: bestLang,
        send: !shouldSkip,
        confidence: shouldSkip ? pSkip : pSend,
        reason: shouldSkip
            ? (usedMaxEvidence ? 'skip-max-evidence' : 'skip-calibrated')
            : (usedMaxEvidence ? 'send-max-evidence' : 'send-calibrated'),
    };
}

/**
 * 对象参数便捷封装（兼容早期调用形式与单测）。
 */
export function decide({ stats, scored, vocab, policy, text, params = DEFAULT_PARAMS, checkReferences = true }) {
    return decideSegment(stats, scored, vocab, policy, params, text, checkReferences);
}
