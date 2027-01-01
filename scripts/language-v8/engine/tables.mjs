// 预建 Unicode 码点分类与小写映射 LUT（零正则单趟扫描底座）

// ASCII 分类码
export const CLS_OTHER = 0;
export const CLS_LATIN = 1;
export const CLS_DIGIT = 2;
export const CLS_APOS = 3;      // ' (0x27) 或 ’ (0x2019)
export const CLS_SENT_END = 4;  // . ! ?
export const CLS_CLOSE = 5;     // ) ] } "

// 字系编号（用于 scriptEdge 检测）
export const SCRIPT_NONE = 0;
export const SCRIPT_LATIN = 1;
export const SCRIPT_CYR = 2;
export const SCRIPT_CJK = 3;
export const SCRIPT_OTHER = 4;

// BMP 分类表 (0x0000..0x1FFF，8 KiB，1 次数组查表即可精确判定外文/拉丁扩展/西里尔扩展)
// 值: 0=非字母/未覆盖, 1=非11语字系字母(foreignScript), 2=拉丁扩展字母(foreignLat), 3=西里尔扩展字母(foreignCyr)
export const BMP_CLASS_LIMIT = 0x2000;
export const BMP_EXTRA_CLASS = new Uint8Array(BMP_CLASS_LIMIT);

function fillRanges(arr, ranges, value) {
    for (let i = 0; i < ranges.length; i++) {
        const r = ranges[i];
        if (typeof r === 'number') arr[r] = value;
        else {
            for (let cp = r[0]; cp <= r[1]; cp++) arr[cp] = value;
        }
    }
}

// 精确对齐 Unicode \p{L} 且非 Latin/Cyrillic/Han/Hiragana/Katakana/Hangul/U+30FC (0x0250..0x1FFF)
fillRanges(BMP_EXTRA_CLASS, [
    [697,705],[710,721],748,750,[880,884],[886,887],[890,893],895,902,[904,906],908,[910,929],
    [931,1013],[1015,1023],[1329,1366],1369,[1376,1416],[1488,1514],[1519,1522],[1568,1610],
    [1646,1647],[1649,1747],1749,[1765,1766],[1774,1775],[1786,1788],1791,1808,[1810,1839],
    [1869,1957],1969,[1994,2026],[2036,2037],2042,[2048,2069],2074,2084,2088,[2112,2136],
    [2144,2154],[2160,2183],[2185,2191],[2208,2249],[2308,2361],2365,2384,[2392,2401],
    [2417,2432],[2437,2444],[2447,2448],[2451,2472],[2474,2480],2482,[2486,2489],2493,2510,
    [2524,2525],[2527,2529],[2544,2545],2556,[2565,2570],[2575,2576],[2579,2600],[2602,2608],
    [2610,2611],[2613,2614],[2616,2617],[2649,2652],2654,[2674,2676],[2693,2701],[2703,2705],
    [2707,2728],[2730,2736],[2738,2739],[2741,2745],2749,2768,[2784,2785],2809,[2821,2828],
    [2831,2832],[2835,2856],[2858,2864],[2866,2867],[2869,2873],2877,[2908,2909],[2911,2913],
    2929,2947,[2949,2954],[2958,2960],[2962,2965],[2969,2970],2972,[2974,2975],[2979,2980],
    [2984,2986],[2990,3001],3024,[3077,3084],[3086,3088],[3090,3112],[3114,3129],3133,
    [3160,3162],[3164,3165],[3168,3169],3200,[3205,3212],[3214,3216],[3218,3240],[3242,3251],
    [3253,3257],3261,[3292,3294],[3296,3297],[3313,3314],[3332,3340],[3342,3344],[3346,3386],
    3389,3406,[3412,3414],[3423,3425],[3450,3455],[3461,3478],[3482,3505],[3507,3515],3517,
    [3520,3526],[3585,3632],[3634,3635],[3648,3654],[3713,3714],3716,[3718,3722],[3724,3747],
    3749,[3751,3760],[3762,3763],3773,[3776,3780],3782,[3804,3807],3840,[3904,3911],[3913,3948],
    [3976,3980],[4096,4138],4159,[4176,4181],[4186,4189],4193,[4197,4198],[4206,4208],
    [4213,4225],4238,[4256,4293],4295,4301,[4304,4346],[4348,4351],[4608,4680],[4682,4685],
    [4688,4694],4696,[4698,4701],[4704,4744],[4746,4749],[4752,4784],[4786,4789],[4792,4798],
    4800,[4802,4805],[4808,4822],[4824,4880],[4882,4885],[4888,4954],[4992,5007],[5024,5109],
    [5112,5117],[5121,5740],[5743,5759],[5761,5786],[5792,5866],[5873,5880],[5888,5905],
    [5919,5937],[5952,5969],[5984,5996],[5998,6000],[6016,6067],6103,6108,[6176,6264],
    [6272,6276],[6279,6312],6314,[6320,6389],[6400,6430],[6480,6509],[6512,6516],[6528,6571],
    [6576,6601],[6656,6678],[6688,6740],6823,[6917,6963],[6981,6988],[7043,7072],[7086,7087],
    [7098,7141],[7168,7203],[7245,7247],[7258,7293],[7312,7354],[7357,7359],[7401,7404],
    [7406,7411],[7413,7414],7418,[7462,7466],[7517,7521],[7526,7530],7615,[7936,7957],
    [7960,7965],[7968,8005],[8008,8013],[8016,8023],8025,8027,8029,[8031,8061],[8064,8116],
    [8118,8124],8126,[8130,8132],[8134,8140],[8144,8147],[8150,8155],[8160,8172],[8178,8180],
    [8182,8188],
], 1);

// 精确对齐 Latin Extended 字母 (0x0250..0x1FFF，不含 0x00C0..0x024F 已有独立表)
fillRanges(BMP_EXTRA_CLASS, [
    [592,696],[736,740],[7424,7461],[7468,7516],[7522,7525],[7531,7543],[7545,7614],[7680,7935],
], 2);

// 精确对齐 Cyrillic Extended 字母 (0x0500..0x1FFF)
fillRanges(BMP_EXTRA_CLASS, [
    [0x0500, 0x052F], [0x1C80, 0x1C8A], 0x1D2B, 0x1D78,
], 3);

// ASCII LUT (0..127)
export const ASCII_CLASS = new Uint8Array(128);
export const ASCII_LOWER = new Uint16Array(128);

for (let i = 0; i < 128; i++) {
    ASCII_LOWER[i] = i >= 65 && i <= 90 ? i + 32 : i;
    if ((i >= 65 && i <= 90) || (i >= 97 && i <= 122)) ASCII_CLASS[i] = CLS_LATIN;
    else if (i >= 48 && i <= 57) ASCII_CLASS[i] = CLS_DIGIT;
    else if (i === 39) ASCII_CLASS[i] = CLS_APOS;
    else if (i === 46 || i === 33 || i === 63) ASCII_CLASS[i] = CLS_SENT_END;
    else if (i === 41 || i === 93 || i === 125 || i === 34) ASCII_CLASS[i] = CLS_CLOSE;
}

// 6 拉丁语 (en/fr/de/es/it/pt) 合法非 ASCII 字母（含 ª/º 西意葡序数符号，开放 ui/prose 0 误伤）
const ALLOWED_LATIN_EXT = new Set([
    0x00AA, 0x00BA, // ª º
    0x00C0, 0x00C1, 0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, // À Á Â Ã Ä Å Æ Ç
    0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC, 0x00CD, 0x00CE, 0x00CF, // È É Ê Ë Ì Í Î Ï
    0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D9, 0x00DA, // Ñ Ò Ó Ô Õ Ö Ù Ú
    0x00DB, 0x00DC, 0x00DD, 0x00DF,                                 // Û Ü Ý ß
    0x00E0, 0x00E1, 0x00E2, 0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, // à á â ã ä å æ ç
    0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED, 0x00EE, 0x00EF, // è é ê ë ì í î ï
    0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F9, 0x00FA, // ñ ò ó ô õ ö ù ú
    0x00FB, 0x00FC, 0x00FD, 0x00FF,                                 // û ü ý ÿ
    0x0152, 0x0153,                                                 // Œ œ
    0x1E9E,                                                         // ẞ
]);

// Latin-1 Supplement & Latin Extended-A/B (0x00C0..0x024F) LUT
// LATIN_EXT_CLASS: 0=非字母, 1=6拉丁语合法字母, 2=其他拉丁语扩展变音符(foreignLat)
export const LATIN_EXT_BASE = 0x00C0;
export const LATIN_EXT_SIZE = 0x0250 - 0x00C0;
export const LATIN_EXT_CLASS = new Uint8Array(LATIN_EXT_SIZE);
export const LATIN_EXT_LOWER = new Uint16Array(LATIN_EXT_SIZE);

for (let cp = LATIN_EXT_BASE; cp < 0x0250; cp++) {
    const idx = cp - LATIN_EXT_BASE;
    if (cp === 0x00D7 || cp === 0x00F7) {
        LATIN_EXT_CLASS[idx] = 0;
        LATIN_EXT_LOWER[idx] = cp;
        continue;
    }
    const low = String.fromCharCode(cp).toLowerCase();
    LATIN_EXT_LOWER[idx] = cp === 0x0130 ? 0x0069 : low.codePointAt(0);
    LATIN_EXT_CLASS[idx] = ALLOWED_LATIN_EXT.has(cp) ? 1 : 2;
}

// Cyrillic (0x0400..0x04FF) LUT
// bit 0: 是否西里尔字母
// bit 1: 是否俄/乌合法字母 (А-Я а-я Ёё Іі Її Єє Ґґ)
// bit 2: 是否俄语独有 (ы э ъ ё)
// bit 3: 是否乌语独有 (і ї є ґ)
export const CYR_BASE = 0x0400;
export const CYR_SIZE = 0x0100;
export const CYR_INFO = new Uint8Array(CYR_SIZE);
export const CYR_LOWER = new Uint16Array(CYR_SIZE);

const RU_UNIQUE = new Set([0x042B, 0x044B, 0x042D, 0x044D, 0x042A, 0x044A, 0x0401, 0x0451]); // ЫыЭэЪъЁё
const UK_UNIQUE = new Set([0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491]); // ІіЇїЄєҐґ

for (let cp = 0x0400; cp <= 0x04FF; cp++) {
    const idx = cp - CYR_BASE;
    CYR_LOWER[idx] = String.fromCharCode(cp).toLowerCase().codePointAt(0);
    if (cp >= 0x0482 && cp <= 0x0489) {
        CYR_INFO[idx] = 0;
        continue;
    }
    let flags = 1;
    const isBasicRu = (cp >= 0x0410 && cp <= 0x044F) || cp === 0x0401 || cp === 0x0451;
    const isUk = UK_UNIQUE.has(cp);
    if (isBasicRu || isUk) flags |= 2;
    if (RU_UNIQUE.has(cp)) flags |= 4;
    if (isUk) flags |= 8;
    CYR_INFO[idx] = flags;
}

// 中文特征字（粤语 / 文言 / 现代白话）— 仅在遇到汉字时查表
export function classifyHanFeature(cp) {
    switch (cp) {
        // 粤语：[嘅咗嚟啲咁唔佢冇喺哋嗰嘢俾睇乜嗮𠵱]
        case 0x5605: case 0x5497: case 0x569F: case 0x5572: case 0x5481:
        case 0x5514: case 0x4F62: case 0x5187: case 0x55BA: case 0x54CB:
        case 0x55F0: case 0x5622: case 0x4FFE: case 0x7747: case 0x4E5C:
        case 0x55EE: case 0x20D71:
            return 1;
        // 文言：[曰矣焉兮遂乃蓋昔朕之其者也]
        case 0x66F0: case 0x77E3: case 0x7109: case 0x516E: case 0x9042:
        case 0x4E43: case 0x84CB: case 0x6614: case 0x6715: case 0x4E4B:
        case 0x5176: case 0x8005: case 0x4E5F:
            return 2;
        // 现代白话：[的这這个個了们們该区与还达并从对时现为将]
        case 0x7684: case 0x8FD9: case 0x9019: case 0x4E2A: case 0x500B:
        case 0x4E86: case 0x4EEC: case 0x5011: case 0x8BE5: case 0x533A:
        case 0x4E0E: case 0x8FD8: case 0x8FBE: case 0x5E76: case 0x4ECE:
        case 0x5BF9: case 0x65F6: case 0x73B0: case 0x4E3A: case 0x5C06:
            return 3;
        default:
            return 0;
    }
}

/** BMP 码点是否属于汉字 */
export function isHanBMP(cp) {
    return (cp >= 0x4E00 && cp <= 0x9FFF) ||
        (cp >= 0x3400 && cp <= 0x4DBF) ||
        (cp >= 0xF900 && cp <= 0xFAFF);
}

/** BMP 码点是否属于平/片假名字母（排除 ゠ U+30A0、中点 ・ U+30FB、浊音组合符 0x3099..0x309C；含长音符 U+30FC、半角片假名 U+FF66..U+FF9D） */
export function isKanaBMP(cp) {
    return (cp >= 0x3041 && cp <= 0x3096) ||
        (cp >= 0x309D && cp <= 0x309F) ||
        (cp >= 0x30A1 && cp <= 0x30FA) ||
        (cp >= 0x30FC && cp <= 0x30FF) ||
        (cp >= 0x31F0 && cp <= 0x31FF) ||
        (cp >= 0xFF66 && cp <= 0xFF9D);
}

/** BMP 码点是否属于韩文谚文（音节 + 兼容字母 + 基础字母） */
export function isHangulBMP(cp) {
    return (cp >= 0xAC00 && cp <= 0xD7A3) ||
        (cp >= 0x1100 && cp <= 0x11FF) ||
        (cp >= 0x3130 && cp <= 0x318F);
}

/** 非 11 语字系字母判定（0x0250..0x1FFF 精确查表 + 高段罕见文字） */
export function isForeignScriptBMP(cp) {
    if (cp < BMP_CLASS_LIMIT) return BMP_EXTRA_CLASS[cp] === 1;
    // 高位 BMP 外文块：提非纳、阿拉伯/叙利亚表现形式、彝文、傈僳、切罗基扩展等
    return (cp >= 0x2D30 && cp <= 0x2D67) ||
        (cp >= 0xA000 && cp <= 0xA48C) ||
        (cp >= 0xA500 && cp <= 0xA62B) ||
        (cp >= 0xAA00 && cp <= 0xAADF) ||
        (cp >= 0xAB01 && cp <= 0xAB2E) ||
        (cp >= 0xFB1D && cp <= 0xFDFF) ||
        (cp >= 0xFE70 && cp <= 0xFEFC);
}

/** BMP 组合音标（需要按需 NFC fallback） */
export function isCombiningMarkBMP(cp) {
    return (cp >= 0x0300 && cp <= 0x036F) ||
        (cp >= 0x1AB0 && cp <= 0x1AFF) ||
        (cp >= 0x1DC0 && cp <= 0x1DFF) ||
        (cp >= 0x20D0 && cp <= 0x20FF);
}

/** 拉丁扩展 D/E/附加 (0x0250..0x1FFF 精确查表 + 高段罕见拉丁扩展) */
export function isExtraLatinLetterBMP(cp) {
    if (cp < BMP_CLASS_LIMIT) return BMP_EXTRA_CLASS[cp] === 2;
    return (cp >= 0x2C60 && cp <= 0x2C7F) ||
        (cp >= 0xA720 && cp <= 0xA7FF);
}

/** CJK/全角句末标点 */
export function isCjkSentEnd(cp) {
    return cp === 0x3002 || cp === 0xFF01 || cp === 0xFF1F; // 。 ！ ？
}

/** 西里尔扩展块（0x0500..0x1FFF 精确查表 + A640..A69F） */
export function isCyrillicExtBMP(cp) {
    if (cp < BMP_CLASS_LIMIT) return BMP_EXTRA_CLASS[cp] === 3;
    return cp >= 0xA640 && cp <= 0xA69F;
}
