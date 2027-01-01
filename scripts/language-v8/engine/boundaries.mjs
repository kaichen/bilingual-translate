// 无重复计算的边界切分器
// 原则：
//   1) 有显式 DOM slots / hints 时：O(k) 零正则直接切分并校验；
//   2) 无显式边界时：先复用整段单趟扫描结果 (wholeScan)；
//      - 若无任何字系切换且无候选句界，直接返回整段；
//      - 若恰好一次字系切换且两侧均有实质内容，直接返回 [0, edge, text.length]；
//      - 仅对包含候选句界的长/多语文本触发子句扫描与打分，并**缓存**每个子句的 scan + score 供下游复用，绝不重算！

import { SCRIPT_CJK } from './tables.mjs';
import { createScanResult, scanText } from './scanner.mjs';
import { createScoreResult, scoreScan } from './scorer.mjs';

export const DEFAULT_MAX_SEGMENTS = 64;

/** 轻量校验 UTF-16 代理对边界是否完整（代替 slice().isWellFormed()，零字符串分配） */
function isWellFormedSlice(text, start, end) {
    if (start < end) {
        const first = text.charCodeAt(start);
        if (first >= 0xDC00 && first <= 0xDFFF) return false;
        const last = text.charCodeAt(end - 1);
        if (last >= 0xD800 && last <= 0xDBFF) return false;
    }
    for (let i = start; i < end; i++) {
        const c = text.charCodeAt(i);
        if (c >= 0xD800 && c <= 0xDBFF) {
            if (i + 1 >= end) return false;
            const lo = text.charCodeAt(i + 1);
            if (lo < 0xDC00 || lo > 0xDFFF) return false;
            i++;
        } else if (c >= 0xDC00 && c <= 0xDFFF) {
            return false;
        }
    }
    return true;
}

/** 创建可复用的边界切分结果容器（含预分配子句 scan & score 缓存槽位） */
export function createBoundaryResult(maxSegments = DEFAULT_MAX_SEGMENTS) {
    const segments = new Array(maxSegments);
    for (let i = 0; i < maxSegments; i++) {
        segments[i] = {
            start: 0,
            end: 0,
            langHint: undefined,
            hasScan: false,
            hasScore: false,
            scan: createScanResult(),
            score: createScoreResult(),
        };
    }
    const seg0AltScan = createScanResult();
    return {
        count: 0,
        segments,
        wholeScan: createScanResult(),
        seg0AltScan,
        wholeScore: createScoreResult(),
        hasWholeScore: false,
        usedExplicit: false,
    };
}

function useWholeAsSingleSeg(out, len) {
    const seg = out.segments[0];
    seg.start = 0;
    seg.end = len;
    seg.langHint = undefined;
    seg.scan = out.wholeScan;
    seg.hasScan = true;
    seg.hasScore = false;
    out.count = 1;
    return out;
}

function isSubstantial(scan) {
    const isCjk = scan.han + scan.kana + scan.hangul > 0 &&
        (scan.han + scan.kana + scan.hangul) >= scan.latin &&
        (scan.han + scan.kana + scan.hangul) >= scan.cyr;
    return isCjk ? scan.letters >= 4 : (scan.letters >= 15 && scan.wordCount >= 4);
}

/** 快速判断句界左侧是否以单字母缩写 (如 "A. ") 结尾，避免误切 */
function endsWithInitialAbbr(text, cutAt) {
    // cutAt 指向 '.' 之后的位置
    if (cutAt < 2 || text.charCodeAt(cutAt - 1) !== 46) return false;
    const prev = text.charCodeAt(cutAt - 2);
    if (!((prev >= 65 && prev <= 90))) return false;
    if (cutAt === 2) return true;
    const before = text.charCodeAt(cutAt - 3);
    return before === 32 || before === 9 || before === 10 || before === 13;
}

/** 判断两个子句之间是否属于明确需要保留的句界（无正则） */
function startsWithClosingPunct(text, pos, end) {
    while (pos < end) {
        const c = text.charCodeAt(pos);
        if (c === 32 || c === 9 || c === 10 || c === 13) { pos++; continue; }
        return c === 41 || c === 93 || c === 125 || c === 34 || c === 0x201D || c === 0x2019 || c === 0x300D || c === 0x300F || c === 0xFF09;
    }
    return false;
}

/** 按起点排序并去重的显式边界缓冲写入 */
function buildExplicitSegments(text, slots, hints, out) {
    const len = text.length;
    const hasSlots = slots && slots.length > 0;
    const list = hasSlots ? slots : hints;
    const maxSeg = out.segments.length;

    if (hasSlots) {
        let last = 0;
        let count = 0;
        // 校验 slots 合法性（与 v2 partitions 语义一致）
        for (let i = 0; i < slots.length; i++) {
            const s = slots[i];
            if (!Number.isInteger(s.start) || !Number.isInteger(s.end) ||
                s.start < last || s.end > len || s.end <= s.start ||
                !isWellFormedSlice(text, s.start, s.end)) {
                throw new RangeError('无效语义区间');
            }
            if (s.start > last && count < maxSeg) {
                const seg = out.segments[count++];
                seg.start = last; seg.end = s.start;
                seg.langHint = undefined; seg.hasScan = false; seg.hasScore = false;
            }
            if (count < maxSeg) {
                const seg = out.segments[count++];
                seg.start = s.start; seg.end = s.end;
                seg.langHint = s.lang; seg.hasScan = false; seg.hasScore = false;
            }
            last = s.end;
        }
        if (last < len && count < maxSeg) {
            const seg = out.segments[count++];
            seg.start = last; seg.end = len;
            seg.langHint = undefined; seg.hasScan = false; seg.hasScore = false;
        }
        out.count = count;
        out.usedExplicit = true;
        return out;
    }

    // hints 非空（无 slots）：按 hints 区间与间隙切分，O(k) 零正则
    // 若 hints 未排序则轻量插入排序（k 通常很小）
    const k = list.length;
    const starts = new Array(k);
    for (let i = 0; i < k; i++) starts[i] = list[i];
    if (k > 1) {
        for (let i = 1; i < k; i++) {
            const cur = starts[i];
            let j = i - 1;
            while (j >= 0 && starts[j].start > cur.start) {
                starts[j + 1] = starts[j];
                j--;
            }
            starts[j + 1] = cur;
        }
    }
    let last = 0, count = 0;
    for (let i = 0; i < k; i++) {
        const h = starts[i];
        const hs = h.start < 0 ? 0 : h.start;
        const he = h.end > len ? len : h.end;
        if (he <= hs || he <= last) continue;
        if (hs > last && count < maxSeg) {
            const seg = out.segments[count++];
            seg.start = last; seg.end = hs;
            seg.langHint = undefined; seg.hasScan = false; seg.hasScore = false;
        }
        if (count < maxSeg) {
            const seg = out.segments[count++];
            seg.start = hs < last ? last : hs;
            seg.end = he;
            seg.langHint = h.lang; seg.hasScan = false; seg.hasScore = false;
        }
        last = he;
    }
    if (last < len && count < maxSeg) {
        const seg = out.segments[count++];
        seg.start = last; seg.end = len;
        seg.langHint = undefined; seg.hasScan = false; seg.hasScore = false;
    }
    out.count = count;
    out.usedExplicit = true;
    return out;
}

/**
 * 首尾句定理快速判定（拆为独立函数保持 findBoundaries 体积小巧以利 V8 内联）。
 * 长段仅在 changes === 1 时切分；若首/末非空句同语或任一过短/低置信，数学上不可能 changes === 1。
 * 返回 true 表示可以安全合并回整段，false 表示首尾异语且各自高置信需继续精确切点扫描。
 */
function probeFirstLastSameOrAmbiguous(text, len, cuts, cutCount, model, out, clauseMaxChars, minMargin) {
    let firstIdx = -1;
    let p = 0;
    for (let i = 0; i <= cutCount; i++) {
        const np = i < cutCount ? cuts[i] : len;
        if (np <= p) continue;
        const sc = scanText(text, p, np, out.segments[0].scan, clauseMaxChars);
        if (sc.letters > 0) { firstIdx = i; break; }
        p = np;
    }
    if (firstIdx < 0) return true;
    const fScan = out.segments[0].scan;
    if (fScan.letters < 4) return true;
    const fScore = scoreScan(fScan, model, undefined, out.segments[0].score);
    if ((fScore.script === 'latin' || fScore.script === 'cyrillic' || fScore.script === 'han') && fScore.margin < minMargin) {
        return true;
    }
    const fLang = fScore.lang;

    let lastIdx = -1;
    for (let i = cutCount; i > firstIdx; i--) {
        const ls = i > 0 ? cuts[i - 1] : 0;
        const le = i < cutCount ? cuts[i] : len;
        if (le <= ls) continue;
        const sc = scanText(text, ls, le, out.segments[1].scan, clauseMaxChars);
        if (sc.letters > 0) { lastIdx = i; break; }
    }
    if (lastIdx < 0) return true;
    const lScan = out.segments[1].scan;
    if (lScan.letters < 4) return true;
    const lScore = scoreScan(lScan, model, undefined, out.segments[1].score);
    if ((lScore.script === 'latin' || lScore.script === 'cyrillic' || lScore.script === 'han') && lScore.margin < minMargin) {
        return true;
    }
    return lScore.lang === fLang;
}

/**
 * 无重复计算边界切分入口。
 * @param {{text: string, hints?: Array, slots?: Array}} input
 * @param {object|null} model 传 null 时仅做结构/字系切分不做子句打分
 * @param {object} out createBoundaryResult() 返回的复用容器
 * @param {object} [opts] { coherentMin = 60, minMarginLong = 2.0, minMarginShort = 1.5 }
 */
export function findBoundaries(input, model = null, out = createBoundaryResult(), opts = undefined) {
    const text = input.text;
    const len = text.length;
    const slots = input.slots;
    const hints = input.hints;
    out.hasWholeScore = false;
    out.usedExplicit = false;

    if (!len) {
        out.count = 0;
        return out;
    }

    // 路径 1：显式 DOM slots / hints，O(k) 零正则直接切分
    if ((slots && slots.length > 0) || (hints && hints.length > 0)) {
        return buildExplicitSegments(text, slots, hints, out);
    }

    // 路径 2：整段单趟零分配扫描（后续所有步骤都复用这份结果）
    const maxChars = model?.maxChars ?? 160;
    const ws = scanText(text, 0, len, out.wholeScan, maxChars);
    const maxSeg = out.segments.length;

    // 2a. 空文本、无字母、非 11 语字系、或纯假名/纯谚文（无字系切换时无需逐句切分）
    if (ws.letters === 0 || ws.script === 'other' ||
        ((ws.script === 'kana' || ws.script === 'hangul') && ws.edge === -1)) {
        return useWholeAsSingleSeg(out, len);
    }

    // 2b. 单一字系切换快路径（如前半中文后半英文，零正则）
    if (ws.edge > 0 && ws.edge < len) {
        const leftSeg = out.segments[0];
        const rightSeg = out.segments[1];
        leftSeg.scan = out.seg0AltScan;
        const ls = scanText(text, 0, ws.edge, leftSeg.scan, maxChars);
        const rs = scanText(text, ws.edge, len, rightSeg.scan, maxChars);
        if (isSubstantial(ls) && isSubstantial(rs) &&
            (ws.edgeScriptLeft === SCRIPT_CJK || ws.edgeScriptRight === SCRIPT_CJK || ls.script !== rs.script)) {
            leftSeg.start = 0; leftSeg.end = ws.edge;
            leftSeg.langHint = undefined; leftSeg.hasScan = true; leftSeg.hasScore = false;
            rightSeg.start = ws.edge; rightSeg.end = len;
            rightSeg.langHint = undefined; rightSeg.hasScan = true; rightSeg.hasScore = false;
            out.count = 2;
            return out;
        }
    }

    // 2c. 无候选句界或极短文本：直接返回整段（零拷贝、不触发任何子句扫描/打分）
    const cutCount = ws.cutCount;
    const minLetters = opts?.minSplitLetters ?? 24;
    if (cutCount === 0 || ws.letters < minLetters || !model) {
        return useWholeAsSingleSeg(out, len);
    }

    // 2d. 仅对有候选句界的长/多语文本逐子句评估，并缓存每个子句的 scan + score
    const coherentMin = opts?.coherentMin ?? 60;
    const isLong = ws.letters >= coherentMin;
    const minMargin = isLong ? (opts?.minMarginLong ?? 2.0) : (opts?.minMarginShort ?? 1.5);
    const cuts = ws.cutBuf;

    // 2c-extra. 零误伤外文变音符/西里尔扩展短路（无字系切换时直接返回整段，跳过子句打分）
    if (ws.edge === -1 && (
        ws.foreignCyr > 0 ||
        (ws.foreignLat >= 2 && ws.foreignLat * 50 >= ws.latin) ||
        (ws.letters < 20 && ws.foreignLat >= 1)
    )) {
        return useWholeAsSingleSeg(out, len);
    }

    // 保护 wholeScan：子句 0 使用独立缓冲 seg0AltScan
    out.segments[0].scan = out.seg0AltScan;
    // 多句超长段（>=3 句界）的子句语种探测使用 48 字母封顶 + 首尾句定理消除 O(k) 扫描
    // （cutCount === 2 时保持 160 字母以便同语合并后无损复用评分缓存）
    const useFastProbe = isLong && cutCount >= 3;
    const clauseMaxChars = useFastProbe ? Math.min(maxChars, 48) : maxChars;

    if (useFastProbe && probeFirstLastSameOrAmbiguous(text, len, cuts, cutCount, model, out, clauseMaxChars, minMargin)) {
        return useWholeAsSingleSeg(out, len);
    }

    let segCount = 0;
    let prevLang;
    let changes = 0;
    let borderSegIdx = -1;
    let ambiguous = false;
    let bestSingleIdx = -1;
    let bestSingleLetters = 0;

    let prevPos = 0;
    for (let i = 0; i <= cutCount; i++) {
        const nextPos = i < cutCount ? cuts[i] : len;
        if (nextPos <= prevPos) continue;
        if (segCount >= maxSeg) { ambiguous = true; break; }
        const seg = out.segments[segCount];
        seg.start = prevPos;
        seg.end = nextPos;
        seg.langHint = undefined;
        const sc = scanText(text, prevPos, nextPos, seg.scan, clauseMaxChars);
        seg.hasScan = true;
        seg.hasScore = false;
        prevPos = nextPos;

        if (sc.letters === 0) continue;
        if (isLong && sc.letters < 4) { ambiguous = true; segCount++; break; }
        const sr = scoreScan(sc, model, undefined, seg.score);
        seg.hasScore = !useFastProbe;
        if (sc.letters > bestSingleLetters) {
            bestSingleLetters = sc.letters;
            bestSingleIdx = segCount;
        }
        segCount++;

        if (sr.script === 'latin' || sr.script === 'cyrillic' || sr.script === 'han') {
            if (sr.margin < minMargin) { ambiguous = true; break; }
        }
        const curLang = sr.lang;
        if (curLang && prevLang && curLang !== prevLang) {
            changes++;
            borderSegIdx = segCount - 1;
        }
        if (curLang) prevLang = curLang;
    }

    // 无语言切换、有歧义、或长文多于一次切换：零拷贝复用 wholeScan 返回整段
    // 当所有子句高置信同语且未降采样 (changes === 0 && !ambiguous && !useFastProbe && bestSingleIdx >= 0) 时直接复用已算好的评分缓存！
    if (ambiguous || changes === 0 || (isLong && changes !== 1)) {
        const single = useWholeAsSingleSeg(out, len);
        if (!ambiguous && !useFastProbe && changes === 0 && bestSingleIdx >= 0) {
            const dst = single.segments[0];
            const srcScore = out.segments[bestSingleIdx].score;
            if (srcScore !== dst.score) {
                copyScoreInto(srcScore, dst.score);
            }
            dst.hasScore = true;
        }
        return single;
    }

    // 长文单次切换：做缩写/闭括号/最小长度安全校验
    if (isLong) {
        const border = out.segments[borderSegIdx].start;
        if (endsWithInitialAbbr(text, border) || startsWithClosingPunct(text, border, len)) {
            return useWholeAsSingleSeg(out, len);
        }
        const minSide = Math.min(18, ws.letters * 0.12);
        // 若恰好只有 2 个有效子句且边界一致，直接复用已缓存的 scan + score
        if (segCount === 2 && borderSegIdx === 1 && out.segments[0].start === 0 && out.segments[1].end === len) {
            const ls = out.segments[0].scan;
            const rs = out.segments[1].scan;
            if (ls.letters < minSide || rs.letters < minSide) {
                return useWholeAsSingleSeg(out, len);
            }
            out.count = 2;
            return out;
        }
        const leftSeg = out.segments[0];
        const rightSeg = out.segments[1];
        const ls = scanText(text, 0, border, leftSeg.scan, maxChars);
        const rs = scanText(text, border, len, rightSeg.scan, maxChars);
        if (ls.letters < minSide || rs.letters < minSide) {
            return useWholeAsSingleSeg(out, len);
        }
        leftSeg.start = 0; leftSeg.end = border; leftSeg.langHint = undefined;
        leftSeg.hasScan = true; leftSeg.hasScore = false;
        rightSeg.start = border; rightSeg.end = len; rightSeg.langHint = undefined;
        rightSeg.hasScan = true; rightSeg.hasScore = false;
        out.count = 2;
        return out;
    }

    // 短文有清晰语言切换：直接保留已缓存好 scan + score 的各子句！
    out.count = segCount;
    return out;
}

function copyScoreInto(src, dst) {
    dst.script = src.script;
    dst.langs = src.langs;
    dst.logitsCount = src.logitsCount;
    dst.lang = src.lang;
    dst.bestIdx = src.bestIdx;
    dst.secondIdx = src.secondIdx;
    dst.margin = src.margin;
    dst.featureCount = src.featureCount;
    dst.scoredChars = src.scoredChars;
    dst.maxWordLang = src.maxWordLang;
    dst.maxWordScore = src.maxWordScore;
    dst.wordEvidenceGap = src.wordEvidenceGap;
    for (let i = 0; i < src.logitsCount; i++) dst.logits[i] = src.logits[i];
    for (let i = 0; i < 6; i++) {
        dst.wordMaxGap[i] = src.wordMaxGap[i];
        dst.wordStrongCount[i] = src.wordStrongCount[i];
    }
}
