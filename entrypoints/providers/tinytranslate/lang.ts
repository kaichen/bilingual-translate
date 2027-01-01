import { detectTextLanguage } from '../../utils/common';
import { languageSample } from '../../translate/urls';
import { commonScriptCounts, hasLetter, scanCommonScripts } from '../../utils/lang-detect';
import type { PackRequirement } from './types';

// TinyTranslate TTPACK03 支持的完整 82 语种代码（与 upstream models.json 严格一致）
export const TINYTRANSLATE_LANGUAGES = [
    'af', 'am', 'ar', 'as', 'az', 'ba', 'be', 'bg', 'bn', 'bs',
    'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'fa',
    'fi', 'fr', 'gl', 'gu', 'he', 'hi', 'hr', 'hu', 'hy', 'id',
    'is', 'it', 'ja', 'jv', 'ka', 'kk', 'km', 'kn', 'ko', 'ku',
    'ky', 'lo', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'mt',
    'my', 'ne', 'nl', 'no', 'or', 'pa', 'pl', 'ps', 'pt', 'ro',
    'ru', 'si', 'sk', 'sl', 'so', 'sq', 'sr', 'sv', 'ta', 'te',
    'tg', 'th', 'tk', 'tl', 'tr', 'tt', 'uk', 'ur', 'uz', 'vi',
    'yue', 'zh',
] as const;

export const TINYTRANSLATE_LANGUAGE_SET: ReadonlySet<string> = new Set(TINYTRANSLATE_LANGUAGES);

// franc ISO 639-3 与常见别名到 TinyTranslate 语种码的归一化表
const ISO3_TO_TINY: Record<string, string> = {
    afr: 'af', amh: 'am', ara: 'ar', arb: 'ar', asm: 'as', aze: 'az',
    bak: 'ba', bel: 'be', ben: 'bn', bos: 'bs', bul: 'bg', cat: 'ca',
    ces: 'cs', cze: 'cs', cmn: 'zh', cym: 'cy', wel: 'cy', dan: 'da',
    deu: 'de', ger: 'de', ell: 'el', gre: 'el', eng: 'en', est: 'et',
    fas: 'fa', per: 'fa', pes: 'fa', fin: 'fi', fra: 'fr', fre: 'fr',
    glg: 'gl', guj: 'gu', heb: 'he', hin: 'hi', hrv: 'hr', hun: 'hu',
    hye: 'hy', arm: 'hy', ind: 'id', isl: 'is', ice: 'is', ita: 'it',
    jav: 'jv', jpn: 'ja', kat: 'ka', geo: 'ka', kaz: 'kk', khm: 'km',
    kan: 'kn', kor: 'ko', kur: 'ku', kir: 'ky', lao: 'lo', lav: 'lv',
    lit: 'lt', mkd: 'mk', mac: 'mk', mal: 'ml', mar: 'mr', mon: 'mn',
    msa: 'ms', may: 'ms', mlt: 'mt', mya: 'my', bur: 'my', nep: 'ne',
    nld: 'nl', dut: 'nl', nob: 'no', nno: 'no', nor: 'no', ori: 'or',
    pan: 'pa', pol: 'pl', pus: 'ps', por: 'pt', ron: 'ro', rum: 'ro',
    rus: 'ru', sin: 'si', slk: 'sk', slo: 'sk', slv: 'sl', som: 'so',
    spa: 'es', sqi: 'sq', alb: 'sq', srp: 'sr', swe: 'sv', tam: 'ta',
    tel: 'te', tgk: 'tg', tha: 'th', tuk: 'tk', tgl: 'tl', fil: 'tl',
    tur: 'tr', tat: 'tt', ukr: 'uk', urd: 'ur', uzb: 'uz', vie: 'vi',
    yue: 'yue', zho: 'zh', chi: 'zh',
};

// 区域 / 文字变体掩码（对齐 upstream src/lib.rs: ctrl_mask_for_locale，bits 7..9）
const LOCALE_VARIANT_ID: Record<string, number> = {
    'uz-cyrl': 1,
    'en-gb': 1,
    'en-au': 2,
    'en-ca': 3,
    'zh-hant': 1,
    'zh-hant-tw': 1,
    'zh-tw': 1,
    'zh-hant-hk': 2,
    'zh-hk': 2,
    'es-es': 1,
    'es-ar': 2,
    'ar-eg': 1,
    'ar-lev': 2,
    'ar-lb': 2,
    'ar-sy': 2,
    'ar-jo': 2,
    'ar-ps': 2,
    'ar-glf': 3,
    'ar-ae': 3,
    'ar-sa': 3,
    'ar-kw': 3,
    'ar-qa': 3,
    'ar-bh': 3,
    'ar-om': 3,
    'de-at': 1,
    'de-ch': 2,
    'fr-ca': 1,
    'pt-pt': 1,
    'sr-latn': 1,
};

// 用于短文本兜底时在用户勾选的源语中筛选同文字系统语种
const LATIN_LANGUAGES = new Set([
    'af', 'az', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'en', 'es',
    'et', 'fi', 'fr', 'gl', 'hr', 'hu', 'id', 'is', 'it', 'jv',
    'ku', 'lt', 'lv', 'ms', 'mt', 'nl', 'no', 'pl', 'pt', 'ro',
    'sk', 'sl', 'so', 'sq', 'sv', 'tk', 'tl', 'tr', 'uz', 'vi',
]);

const CYRILLIC_LANGUAGES = new Set([
    'ba', 'be', 'bg', 'kk', 'ky', 'mk', 'mn', 'ru', 'sr', 'tg', 'tt', 'uk',
]);

// 估算压缩后包体积（字节），用于服务端缺失 Content-Length 时的进度条显示
export const ESTIMATED_PACK_GZIP_BYTES = {
    core: 25_417_297,
    lang: 3_400_000,
    in: 7_050_000,
    out: 7_480_000,
} as const;

export interface TinyTranslateLangTarget {
    code: string;
    ctrlMask: number;
}

export function normalizeTinyTranslateLang(language: string): TinyTranslateLangTarget | undefined {
    const norm = language.trim().toLowerCase().replace(/_/g, '-');
    if (!norm || norm === 'auto' || norm === 'und') return undefined;

    const primaryRaw = norm.split('-')[0];
    const mappedPrimary = ISO3_TO_TINY[primaryRaw] ?? primaryRaw;
    if (!TINYTRANSLATE_LANGUAGE_SET.has(mappedPrimary)) return undefined;

    const variantId = LOCALE_VARIANT_ID[norm] ?? 0;
    return {
        code: mappedPrimary,
        ctrlMask: (variantId & 0b111) << 7,
    };
}

export type SourceResolution =
    | {
        skip: true;
        reason: 'empty' | 'same-language' | 'filtered' | 'unsupported' | 'undetected';
    }
    | {
        skip: false;
        source: string;
        target: string;
        ctrlMask: number;
    };

function normalizeSourceList(sources: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of sources) {
        const norm = normalizeTinyTranslateLang(s);
        if (norm && !seen.has(norm.code)) {
            seen.add(norm.code);
            out.push(norm.code);
        }
    }
    return out;
}

function fallbackShortTextSource(text: string, normalizedSources: string[]): string | undefined {
    const total = scanCommonScripts(text);
    if (!total) return undefined;
    const kana = commonScriptCounts[0];
    const han = commonScriptCounts[1];
    const hangul = commonScriptCounts[2];
    const cyrillic = commonScriptCounts[3];
    const latin = commonScriptCounts[4];
    const other = commonScriptCounts[5];
    const top = Math.max((kana + han) * 3, hangul * 3, cyrillic, latin, other);

    if (top === latin && latin > 0) {
        const candidates = normalizedSources.filter(code => LATIN_LANGUAGES.has(code));
        return candidates.length === 1 ? candidates[0] : 'en';
    }
    if (top === cyrillic && cyrillic > 0) {
        const candidates = normalizedSources.filter(code => CYRILLIC_LANGUAGES.has(code));
        return candidates.length === 1 ? candidates[0] : 'ru';
    }
    return undefined;
}

// 解析单条文本的源语与目标语；引擎不支持 auto，且 src === tgt 必须宿主短路。
export function resolveSourceLanguage(text: string, sources: string[], to: string): SourceResolution {
    const target = normalizeTinyTranslateLang(to);
    if (!target) return { skip: true, reason: 'unsupported' };
    text = languageSample(text);
    if (!hasLetter(text)) return { skip: true, reason: 'empty' };

    const normalizedSources = normalizeSourceList(sources);

    if (normalizedSources.length === 1) {
        const detected = detectTextLanguage(text);
        if (detected?.certain) {
            const detNorm = normalizeTinyTranslateLang(detected.language);
            if (detNorm && detNorm.code === target.code) {
                return { skip: true, reason: 'same-language' };
            }
        }
        const only = normalizedSources[0];
        if (only === target.code) return { skip: true, reason: 'same-language' };
        return { skip: false, source: only, target: target.code, ctrlMask: target.ctrlMask };
    }

    const detected = detectTextLanguage(text);
    let srcCode: string | undefined;
    if (detected?.certain) {
        const detNorm = normalizeTinyTranslateLang(detected.language);
        if (!detNorm) return { skip: true, reason: 'unsupported' };
        srcCode = detNorm.code;
    } else {
        srcCode = fallbackShortTextSource(text, normalizedSources)
            ?? (detected ? normalizeTinyTranslateLang(detected.language)?.code : undefined);
        if (!srcCode) return { skip: true, reason: 'undetected' };
    }

    if (srcCode === target.code) return { skip: true, reason: 'same-language' };
    if (normalizedSources.length > 0 && !normalizedSources.includes(srcCode)) {
        return { skip: true, reason: 'filtered' };
    }
    return { skip: false, source: srcCode, target: target.code, ctrlMask: target.ctrlMask };
}

// 计算当前设置需要下载/加载的完整 .ttpack 清单。
// 若 sources 为空（自动检测），默认包含 'en'（并由状态文案提示用户可在原文语言里勾选所需语种）。
export function requiredPacks(sources: string[], to: string): PackRequirement[] {
    const target = normalizeTinyTranslateLang(to);
    if (!target) return [];

    const normalizedSources = normalizeSourceList(sources);
    const effectiveSources = normalizedSources.length > 0 ? normalizedSources : ['en'];

    const map = new Map<string, PackRequirement>();
    const add = (req: PackRequirement) => {
        if (!map.has(req.file)) map.set(req.file, req);
    };

    add({ file: 'core.ttpack', kind: 'core', estGzipBytes: ESTIMATED_PACK_GZIP_BYTES.core });
    add({ file: `${target.code}.ttpack`, kind: 'lang', lang: target.code, estGzipBytes: ESTIMATED_PACK_GZIP_BYTES.lang });
    add({ file: `${target.code}_out.ttpack`, kind: 'out', lang: target.code, estGzipBytes: ESTIMATED_PACK_GZIP_BYTES.out });
    for (const src of effectiveSources) {
        add({ file: `${src}.ttpack`, kind: 'lang', lang: src, estGzipBytes: ESTIMATED_PACK_GZIP_BYTES.lang });
        add({ file: `${src}_in.ttpack`, kind: 'in', lang: src, estGzipBytes: ESTIMATED_PACK_GZIP_BYTES.in });
    }

    return Array.from(map.values());
}

export function requiredPackFiles(sources: string[], to: string): string[] {
    return requiredPacks(sources, to).map(p => p.file);
}

// 从已缓存的 .ttpack 文件名提取所有语种代码（排序去重）。
export function extractCachedLanguages(files: string[]): string[] {
    const langs = new Set<string>();
    for (const file of files) {
        const match = /^([a-z]{2,3})(?:_(?:in|out))?\.ttpack$/.exec(file);
        if (match && TINYTRANSLATE_LANGUAGE_SET.has(match[1])) {
            langs.add(match[1]);
        }
    }
    return Array.from(langs).sort();
}

export function formatBytesMiB(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
