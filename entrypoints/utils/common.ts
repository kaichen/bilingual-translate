// 防抖限流函数，可传递参数
import { detectLanguageCode } from "./lang-detect";

// 防抖限流函数，可传递参数
export function throttle(fn: (...args: any[]) => void, interval: number) {
    let last = 0; // 维护上次执行的时间
    return function (this: any, ...args: any[]) {
        const now = Date.now();
        // 只有当前时间与上次执行时间差大于等于间隔时才执行
        if (now - last >= interval) {
            last = now;
            fn.apply(this, args);  // 使用 apply 来传递参数数组
        }
    };
}

const DETECT_LANG_CACHE_MAX = 512;
const detectLangCache = new Map<string, string>();

// 输出标准的语言类型，franc 只返回最可信的结果，francAll 返回所有结果并包含确信度
export function detectlang(origin: string): string {
    const cached = detectLangCache.get(origin);
    if (cached !== undefined) return cached;
    const find = detectLanguageCode(origin);
    let result: string;
    // 返回对应的标准语言代码
    switch (find) {
        case "cmn":
            result = "zh-Hans";
            break;
        case "eng":
            result = "en";
            break;
        case "jpn":
            result = "ja";
            break;
        case "kor":
            result = "ko";
            break;
        case "fra":
            result = "fr";
            break;
        case "rus":
            result = "ru";
            break;
        default:
            result = find; // 返回其他语言的识别结果
    }
    if (detectLangCache.size >= DETECT_LANG_CACHE_MAX) {
        const oldest = detectLangCache.keys().next().value;
        if (oldest !== undefined) detectLangCache.delete(oldest);
    }
    detectLangCache.set(origin, result);
    return result;
}

// 拉丁字母等靠统计才能区分的文字，至少这么长才用 franc，否则按页面语言。
const STATISTICAL_MIN_LENGTH = 60;
// 正文样本至少这么长才用它判断页面语言，否则退回页面声明的语言。
const PAGE_SAMPLE_MIN_LENGTH = 200;
const PAGE_SAMPLE_MAX_LENGTH = 2000;
// 不使用拉丁字母 / 使用西里尔字母的页面语言（两字码来自声明，三字码来自 franc）。
const NON_LATIN_LANGUAGE = /^(ja|zh|ko|ru|uk|bg|sr|be|ar|he|fa|th|hi|el|jpn|cmn|kor|rus|ukr|bul|srp|bel|arb|heb|pes|tha|hin|ell)\b/;
const CYRILLIC_LANGUAGE = /^(ru|uk|bg|sr|be|rus|ukr|bul|srp|bel)\b/;

// 单遍正则同时统计假名 / 汉字 / 韩文 / 西里尔 / 拉丁 / 其他字母，避免 6 次全文扫描和临时数组分配。
const RE_SCRIPTS = /([\p{Script=Hiragana}\p{Script=Katakana}])|(\p{Script=Han})|(\p{Script=Hangul})|(\p{Script=Cyrillic})|(\p{Script=Latin})|(\p{L})/gu;

// 语言判断结果：certain 为 false 表示靠页面语言兜底得来，只能用来判断「已是目标语言」，不能据此排除原文语言。
export interface DetectedLanguage {
    language: string;
    certain: boolean;
}

// 判断一段文字的语言：先看文字种类（假名、韩文等一眼可辨），拿不准的再看长度决定用 franc 还是页面语言。
// 没有任何文字（数字、符号、空白）或无从判断时返回 undefined。纯函数，可单测。
// pageLanguage 可传函数，只在真正要用页面语言的分支才求值。
export function detectTextLanguage(text: string, pageLanguage?: string | (() => string | undefined)): DetectedLanguage | undefined {
    let kana = 0, han = 0, hangul = 0, cyrillic = 0, latin = 0, other = 0;
    RE_SCRIPTS.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = RE_SCRIPTS.exec(text)) !== null) {
        if (match[1] !== undefined) kana++;
        else if (match[2] !== undefined) han++;
        else if (match[3] !== undefined) hangul++;
        else if (match[4] !== undefined) cyrillic++;
        else if (match[5] !== undefined) latin++;
        else other++;
    }
    const letters = kana + han + hangul + cyrillic + latin + other;
    if (!letters) return undefined;

    // 日文、中文、韩文里常夹着拉丁字母的品牌名和术语，一个字的信息量也更大，按 3 倍计。
    const cjk = (kana + han) * 3;
    const top = Math.max(cjk, hangul * 3, cyrillic, latin, other);
    const long = text.trim().length >= STATISTICAL_MIN_LENGTH;
    const page = () => typeof pageLanguage === 'function' ? pageLanguage() : pageLanguage;
    const certain = (language: string) => ({ language, certain: true });
    const guess = (language: string | undefined) => language ? { language, certain: false } : undefined;
    const statistical = (force = false) => {
        const detected = long || force ? detectlang(text.trim()) : 'und';
        return detected === 'und' ? undefined : certain(detected);
    };

    if (top === cjk) {
        // 有假名一定是日语；纯汉字在日语页面里按日语，其余按中文。
        if (kana) return certain('ja');
        return certain(/^(ja|jpn)\b/.test(page() ?? '') ? 'ja' : 'zh-Hans');
    }
    if (top === hangul * 3) return certain('ko');
    if (top === cyrillic) {
        const statistic = statistical();
        if (statistic) return statistic;
        const language = page();
        return guess(language && CYRILLIC_LANGUAGE.test(language) ? language : 'ru');
    }
    if (top === latin) {
        // 短的拉丁字母文本统计检测不可靠：跟随页面语言；非拉丁语页面里的短句按英语。都只是猜测。
        const statistic = statistical();
        if (statistic) return statistic;
        const language = page();
        return guess(!language ? undefined : NON_LATIN_LANGUAGE.test(language) ? 'en' : language);
    }
    // 其他文字和页面语言无关，不论长短都交给 franc；认不出就当未知。
    return statistical(true);
}

// 页面语言：正文样本够长时按样本判断（页面声明常常不准），否则用 html lang / meta 声明。纯函数，可单测。
export function resolvePageLanguage(sample: string, declared: string): string | undefined {
    const primary = declared.trim().toLowerCase().split(/[-_]/)[0];
    const declaredLanguage = !primary ? undefined : primary === 'zh' ? 'zh-Hans' : primary;
    if (sample.length < PAGE_SAMPLE_MIN_LENGTH) return declaredLanguage;
    return detectTextLanguage(sample, declaredLanguage)?.language ?? declaredLanguage;
}

// 采样时跳过的标签，以及本扩展注入的译文 / 加载 / 重试 / 提示元素和单语模式下已换成译文的节点。
// 注意双语模式的原文节点带 bilingual-translate-bilingual、失败节点带 bilingual-translate-failure，不能按类名前缀一刀切。
const SAMPLE_SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'textarea']);
const SAMPLE_SKIP_SELECTOR = [
    '[hidden]',
    '.bilingual-translate-bilingual-content',
    '.bilingual-translate-loading',
    '.bilingual-translate-retry-wrapper',
    '.bilingual-translate-toast',
    '[data-bt-translated="true"]:not(.bilingual-translate-bilingual)',
].join(', ');

// 按文档顺序收集正文文字，够 maxLength 字符就停。用 childNodes 递归而不是 innerText：不强制布局，也能排除本扩展的译文。
export function collectPageSample(root: Node, maxLength = PAGE_SAMPLE_MAX_LENGTH): string {
    let sample = '';
    const visit = (node: Node) => {
        for (let child = node.firstChild; child && sample.length < maxLength; child = child.nextSibling) {
            if (child.nodeType === Node.TEXT_NODE) {
                sample += (child.nodeValue ?? '').replace(/\s+/g, ' ');
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                const element = child as Element;
                if (SAMPLE_SKIP_TAGS.has(element.localName) || element.matches(SAMPLE_SKIP_SELECTOR)) continue;
                visit(element);
            }
        }
    };
    visit(root);
    return sample.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

// 样本不够时很可能是单页应用还没渲染完，很快重算；够了也定期重算，应对换地址后内容才更新。
const PAGE_LANGUAGE_SHORT_TTL = 2_000;
const PAGE_LANGUAGE_TTL = 10_000;
let pageLanguageCache: { url: string; language?: string; expires: number } | undefined;

// 读取当前页面的语言，按地址缓存一段时间。
export function getPageLanguage(): string | undefined {
    if (typeof document === 'undefined') return undefined;
    const now = Date.now();
    if (pageLanguageCache?.url === location.href && now < pageLanguageCache.expires) return pageLanguageCache.language;
    const root = document.querySelector('main, article') ?? document.body;
    const sample = root ? collectPageSample(root) : '';
    const declared = document.documentElement.lang
        || document.querySelector('meta[http-equiv="content-language" i]')?.getAttribute('content')
        || document.querySelector('meta[property="og:locale"]')?.getAttribute('content')
        || '';
    const language = resolvePageLanguage(sample, declared);
    const ttl = sample.length >= PAGE_SAMPLE_MIN_LENGTH ? PAGE_LANGUAGE_TTL : PAGE_LANGUAGE_SHORT_TTL;
    pageLanguageCache = { url: location.href, language, expires: now + ttl };
    return language;
}

// 翻译前的唯一语言闸：没有文字、已是目标语言、或确定不在「需要翻译的原文语言」列表内，都跳过。
// 列表为空表示全部翻译；判断不出语言、或只是按页面语言猜的结果不在列表内时放行。
export function shouldSkipTranslation(
    text: string, targetLang: string, sourceLanguages: string[] = [], pageLanguage: () => string | undefined = getPageLanguage,
): boolean {
    if (!text || !/\p{L}/u.test(text)) return true;
    const detected = detectTextLanguage(text, pageLanguage);
    if (!detected) return false;
    if (detected.language === targetLang) return true;
    return detected.certain && sourceLanguages.length > 0 && !sourceLanguages.includes(detected.language);
}

// 获取触摸点的中心位置
export function getCenterPoint(touches: TouchList, point: number): { x: number, y: number } | undefined {
    // 检查触摸点数量是否等于指定的数量
    if (touches.length !== point) return;

    let centerX = 0;
    let centerY = 0;
    // 累加所有触摸点的坐标
    for (let i = 0; i < touches.length; i++) {
        centerX += touches[i].clientX;
        centerY += touches[i].clientY;
    }
    // 计算中心点坐标
    centerX /= touches.length;
    centerY /= touches.length;

    return {x: centerX, y: centerY};
}