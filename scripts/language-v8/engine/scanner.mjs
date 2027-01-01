// 单趟零分配 UTF-16 charCodeAt 扫描器（严格对齐 #11 契约）
// 一次遍历同时完成：
//   1) 全量字系/变音符/俄乌独有/粤语文言计数（不封顶）
//   2) 生成分字系规范化缓冲 (latBuf / cyrBuf / hanBuf)，按 maxChars (默认 160) 字母封顶，复用固定 Int32Array
//   3) 记录单一 scriptEdge 与候选句界位置 (cutBuf)
//   4) 仅在遇到组合音标 (0x0300..0x036F 等) 时按需 NFC fallback

import {
    ASCII_CLASS, ASCII_LOWER,
    CLS_LATIN, CLS_DIGIT, CLS_APOS, CLS_SENT_END, CLS_CLOSE,
    SCRIPT_NONE, SCRIPT_LATIN, SCRIPT_CYR, SCRIPT_CJK, SCRIPT_OTHER,
    LATIN_EXT_BASE, LATIN_EXT_CLASS, LATIN_EXT_LOWER,
    CYR_BASE, CYR_INFO, CYR_LOWER,
    classifyHanFeature,
    isHanBMP, isKanaBMP, isHangulBMP,
    isForeignScriptBMP, isCombiningMarkBMP, isExtraLatinLetterBMP,
    isCjkSentEnd, isCyrillicExtBMP,
} from './tables.mjs';

export const DEFAULT_MAX_CHARS = 160;
export const DEFAULT_LAT_BUF_CAP = 384; // 足够容纳 ' ' + 160 字母 + 词间空格 + 词内撇号 + ' '
export const DEFAULT_CYR_BUF_CAP = 384;
export const DEFAULT_HAN_BUF_CAP = 192;
export const DEFAULT_MAX_CUTS = 128;

/** 创建可复用的扫描结果容器（稳态零堆分配） */
export function createScanResult(
    maxLatBuf = DEFAULT_LAT_BUF_CAP,
    maxCyrBuf = DEFAULT_CYR_BUF_CAP,
    maxHanBuf = DEFAULT_HAN_BUF_CAP,
    maxCuts = DEFAULT_MAX_CUTS,
) {
    return {
        // 全量字系与字符计数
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
        hasApostrophe: false,
        hasCantonese: false,
        hasClassicalZh: false,
        hasModernZh: false,
        hasCombining: false,
        // 规范化缓冲（latBuf / cyrBuf 自带首尾单空格 ' '；hanBuf 无空格连续）
        latBuf: new Int32Array(maxLatBuf),
        latBufLen: 0,
        cyrBuf: new Int32Array(maxCyrBuf),
        cyrBufLen: 0,
        hanBuf: new Int32Array(maxHanBuf),
        hanBufLen: 0,
        // 边界线索
        edge: -1,
        edgeScriptLeft: SCRIPT_NONE,
        edgeScriptRight: SCRIPT_NONE,
        cutBuf: new Int32Array(maxCuts),
        cutCount: 0,
        // 原始范围
        start: 0,
        end: 0,
        // #11 契约粗字系枚举: 'none'|'latin'|'cyrillic'|'han'|'kana'|'hangul'|'other'|'mixed'
        script: 'none',
    };
}

function resetScan(out, start, end) {
    out.letters = 0;
    out.latin = 0;
    out.cyr = 0;
    out.han = 0;
    out.kana = 0;
    out.hangul = 0;
    out.foreignScript = 0;
    out.foreignLat = 0;
    out.foreignCyr = 0;
    out.ruUnique = 0;
    out.ukUnique = 0;
    out.wordCount = 0;
    out.latinWords = 0;
    out.hasApostrophe = false;
    out.hasCantonese = false;
    out.hasClassicalZh = false;
    out.hasModernZh = false;
    out.hasCombining = false;
    out.latBufLen = 0;
    out.cyrBufLen = 0;
    out.hanBufLen = 0;
    out.edge = -1;
    out.edgeScriptLeft = SCRIPT_NONE;
    out.edgeScriptRight = SCRIPT_NONE;
    out.cutCount = 0;
    out.start = start;
    out.end = end;
    out.script = 'none';
}

function finalizeScript(out) {
    const { letters, latin, cyr, han, kana, hangul, foreignScript } = out;
    if (letters === 0) {
        out.script = 'none';
        return;
    }
    if (hangul >= 1 && !cyr && !kana && hangul * 3 >= latin) {
        out.script = 'hangul';
        return;
    }
    if (kana >= 2 && !cyr && !hangul && (kana + han) * 2 >= latin) {
        out.script = 'kana';
        return;
    }
    if (foreignScript * 10 >= letters && (foreignScript >= 2 || letters < 20)) {
        out.script = 'other';
        return;
    }
    if (han >= 2 && han * 3 >= latin && !kana && !hangul && han >= cyr) {
        out.script = 'han';
        return;
    }
    // 显著双字系并存（无明确单一主导）标记 mixed
    if (cyr > 0 && latin > 0 && Math.min(cyr, latin) * 4 >= letters && Math.abs(cyr - latin) * 5 < letters) {
        out.script = 'mixed';
        return;
    }
    if (cyr >= 1 && cyr >= latin && cyr >= han) {
        out.script = 'cyrillic';
    } else if (latin >= 1) {
        out.script = 'latin';
    } else if (han >= 1) {
        out.script = 'han';
    } else if (kana >= 1) {
        out.script = 'kana';
    } else if (hangul >= 1) {
        out.script = 'hangul';
    } else {
        out.script = 'other';
    }
}

/** 内部单趟核心扫描（全局部寄存器计数，稳态零堆分配） */
function scanCore(text, start, end, out, maxChars, skipCombiningCheck) {
    const lBuf = out.latBuf;
    const lCap = lBuf.length - 1; // 预留末尾单空格槽位
    const cBuf = out.cyrBuf;
    const cCap = cBuf.length - 1; // 预留末尾单空格槽位
    const hBuf = out.hanBuf;
    const hCap = hBuf.length < maxChars ? hBuf.length : maxChars;
    const cutBuf = out.cutBuf;
    const cutCap = cutBuf.length;

    let letters = 0, latin = 0, cyr = 0, han = 0, kana = 0, hangul = 0;
    let foreignScript = 0, foreignLat = 0, foreignCyr = 0;
    let ruUnique = 0, ukUnique = 0, wordCount = 0, latinWords = 0;
    let hasApostrophe = false, hasCantonese = false, hasClassicalZh = false, hasModernZh = false;

    let lLen = 0, cLen = 0, hLen = 0, cutCount = 0;
    let lLetters = 0, cLetters = 0;
    let lNeedSpace = false, cNeedSpace = false;
    let prevInWord = false, prevInLatin = false, prevInCyr = false;
    let pendingLatinApos = false;
    let lastScript = SCRIPT_NONE, edge = -1, edgeCount = 0, edgeLeft = SCRIPT_NONE, edgeRight = SCRIPT_NONE;
    let cjkRun = 0, cyrRun = 0;
    let sentPending = false, sentCutAt = -1, prevWasLetter = false, prevWasDigit = false;
    let pendingSpaceForSent = false;

    for (let i = start; i < end; i++) {
        const cp = text.charCodeAt(i);

        // === 快速 ASCII 分支（覆盖网页绝大多数字符）===
        if (cp < 128) {
            const cls = ASCII_CLASS[cp];
            if (cls === CLS_LATIN) {
                if (sentPending && cutCount < cutCap) {
                    cutBuf[cutCount++] = sentCutAt;
                    sentPending = false;
                }
                if (!prevInWord) { wordCount++; prevInWord = true; }
                if (!prevInLatin) { latinWords++; prevInLatin = true; }
                if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_LATIN) {
                    if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_LATIN; }
                    else edge = -1;
                    edgeCount++;
                }
                lastScript = SCRIPT_LATIN;
                cjkRun = 0;
                cyrRun = 0;
                prevInCyr = false;
                if (cLen > 0) cNeedSpace = true;

                // 词首单字符处理
                if (lLetters < maxChars && lLen < lCap) {
                    if (lLen === 0) lBuf[lLen++] = 32;
                    if (pendingLatinApos) {
                        if (lLen + 2 <= lCap) {
                            lBuf[lLen++] = 39;
                            hasApostrophe = true;
                        }
                        pendingLatinApos = false;
                    } else if (lNeedSpace) {
                        lBuf[lLen++] = 32;
                        lNeedSpace = false;
                    }
                    if (lLen < lCap) {
                        lBuf[lLen++] = ASCII_LOWER[cp];
                        lLetters++;
                    }
                    letters++;
                    latin++;
                    // === 紧循环：连续 ASCII 拉丁字母（每词只检查一次状态/边界）===
                    let j = i + 1;
                    const writeBudget = Math.min(end, j + (maxChars - lLetters), j + (lCap - lLen));
                    while (j < writeBudget) {
                        const c2 = text.charCodeAt(j);
                        if (c2 >= 128 || ASCII_CLASS[c2] !== CLS_LATIN) break;
                        lBuf[lLen++] = ASCII_LOWER[c2];
                        j++;
                    }
                    const run1 = j - (i + 1);
                    if (run1 > 0) {
                        lLetters += run1;
                        letters += run1;
                        latin += run1;
                    }
                    // 若超过 maxChars 封顶，继续快速计数连续 ASCII 拉丁字母（不写缓冲）
                    while (j < end) {
                        const c2 = text.charCodeAt(j);
                        if (c2 >= 128 || ASCII_CLASS[c2] !== CLS_LATIN) break;
                        j++;
                    }
                    const run2 = j - (i + 1 + run1);
                    if (run2 > 0) {
                        letters += run2;
                        latin += run2;
                    }
                    i = j - 1;
                } else {
                    pendingLatinApos = false;
                    let j = i + 1;
                    while (j < end) {
                        const c2 = text.charCodeAt(j);
                        if (c2 >= 128 || ASCII_CLASS[c2] !== CLS_LATIN) break;
                        j++;
                    }
                    const run = j - i;
                    letters += run;
                    latin += run;
                    i = j - 1;
                }
                prevWasLetter = true;
                prevWasDigit = false;
                continue;
            }
            if (cls === CLS_APOS) {
                if (prevInLatin) {
                    if (pendingLatinApos) {
                        pendingLatinApos = false;
                        prevInWord = false;
                        prevInLatin = false;
                        if (lLen > 0) lNeedSpace = true;
                    } else {
                        pendingLatinApos = true;
                    }
                } else {
                    prevInWord = false;
                }
                if (prevInCyr) {
                    prevInCyr = false;
                    if (cLen > 0) cNeedSpace = true;
                }
                continue;
            }
            if (cls === CLS_DIGIT) {
                pendingLatinApos = false;
                prevInWord = false;
                prevInLatin = false;
                prevInCyr = false;
                if (lLen > 0) lNeedSpace = true;
                if (cLen > 0) cNeedSpace = true;
                cjkRun = 0;
                cyrRun = 0;
                prevWasDigit = true;
                prevWasLetter = false;
                continue;
            }
            if (cls === CLS_SENT_END) {
                pendingLatinApos = false;
                prevInWord = false;
                prevInLatin = false;
                prevInCyr = false;
                if (lLen > 0) lNeedSpace = true;
                if (cLen > 0) cNeedSpace = true;
                cjkRun = 0;
                cyrRun = 0;
                if (prevWasLetter || (cp === 46 && prevWasDigit)) {
                    sentPending = true;
                    sentCutAt = i + 1;
                    pendingSpaceForSent = cp === 46 && prevWasDigit;
                }
                prevWasLetter = false;
                prevWasDigit = false;
                continue;
            }
            pendingLatinApos = false;
            prevInWord = false;
            prevInLatin = false;
            prevInCyr = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            cjkRun = 0;
            cyrRun = 0;
            if (sentPending && cp === 32) {
                pendingSpaceForSent = false;
            } else if (sentPending && cls !== CLS_CLOSE && cp !== 9 && cp !== 10 && cp !== 13) {
                if (pendingSpaceForSent) sentPending = false;
            }
            prevWasLetter = false;
            prevWasDigit = false;
            continue;
        }

        // === 非 ASCII 分支 ===
        if (!skipCombiningCheck && isCombiningMarkBMP(cp)) {
            const norm = text.slice(start, end).normalize('NFC');
            scanCore(norm, 0, norm.length, out, maxChars, true);
            out.hasCombining = true;
            // norm 坐标与原 text 可能偏移，清空 edge/cutBuf 避免切片错位
            out.edge = -1;
            out.edgeScriptLeft = SCRIPT_NONE;
            out.edgeScriptRight = SCRIPT_NONE;
            out.cutCount = 0;
            out.start = start;
            out.end = end;
            return out;
        }

        if (cp === 0x2019 || cp === 0x02BC) {
            if (prevInLatin) {
                if (pendingLatinApos) {
                    pendingLatinApos = false;
                    prevInWord = false;
                    prevInLatin = false;
                    if (lLen > 0) lNeedSpace = true;
                } else {
                    pendingLatinApos = true;
                }
            } else {
                prevInWord = false;
            }
            if (prevInCyr) {
                prevInCyr = false;
                if (cLen > 0) cNeedSpace = true;
            }
            continue;
        }

        if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < end) {
            const lo = text.charCodeAt(i + 1);
            if (lo >= 0xDC00 && lo <= 0xDFFF) {
                const fullCp = ((cp - 0xD800) << 10) + (lo - 0xDC00) + 0x10000;
                i++;
                pendingLatinApos = false;
                prevInLatin = false;
                prevInCyr = false;
                if (fullCp >= 0x20000 && fullCp <= 0x323AF) {
                    if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
                    letters++;
                    han++;
                    if (fullCp === 0x20D71) hasCantonese = true;
                    if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_CJK) {
                        if (edgeCount === 0) { edge = i - 1; edgeLeft = lastScript; edgeRight = SCRIPT_CJK; }
                        else edge = -1;
                        edgeCount++;
                    }
                    lastScript = SCRIPT_CJK;
                    if (cyrRun >= 2 && cutCount < cutCap) cutBuf[cutCount++] = i - 1;
                    cjkRun++;
                    cyrRun = 0;
                    prevInWord = false;
                    prevWasLetter = true;
                } else {
                    prevInWord = false;
                    prevWasLetter = false;
                }
                if (lLen > 0) lNeedSpace = true;
                if (cLen > 0) cNeedSpace = true;
                prevWasDigit = false;
                continue;
            }
        }

        if (cp >= LATIN_EXT_BASE && cp < 0x0250) {
            const idx = cp - LATIN_EXT_BASE;
            const lCls = LATIN_EXT_CLASS[idx];
            if (lCls === 0) {
                pendingLatinApos = false;
                prevInWord = false;
                prevInLatin = false;
                prevInCyr = false;
                if (lLen > 0) lNeedSpace = true;
                if (cLen > 0) cNeedSpace = true;
                cjkRun = 0;
                cyrRun = 0;
                prevWasLetter = false;
                prevWasDigit = false;
                continue;
            }
            if (lCls === 2) foreignLat++;
            if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
            if (!prevInWord) { wordCount++; prevInWord = true; }
            if (!prevInLatin) { latinWords++; prevInLatin = true; }
            letters++;
            latin++;
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_LATIN) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_LATIN; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_LATIN;
            cjkRun = 0;
            cyrRun = 0;
            prevInCyr = false;
            if (cLen > 0) cNeedSpace = true;
            if (lLetters < maxChars && lLen < lCap) {
                if (lLen === 0) lBuf[lLen++] = 32;
                if (pendingLatinApos) {
                    if (lLen + 2 <= lCap) { lBuf[lLen++] = 39; hasApostrophe = true; }
                    pendingLatinApos = false;
                } else if (lNeedSpace) {
                    lBuf[lLen++] = 32;
                    lNeedSpace = false;
                }
                if (lLen < lCap) {
                    lBuf[lLen++] = LATIN_EXT_LOWER[idx];
                    lLetters++;
                }
            } else {
                pendingLatinApos = false;
            }
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (cp >= CYR_BASE && cp <= 0x04FF) {
            const info = CYR_INFO[cp - CYR_BASE];
            if (info === 0) {
                pendingLatinApos = false;
                prevInWord = false;
                prevInLatin = false;
                prevInCyr = false;
                prevWasLetter = false;
                prevWasDigit = false;
                continue;
            }
            if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
            if (!prevInWord) { wordCount++; prevInWord = true; }
            letters++;
            cyr++;
            if ((info & 2) === 0) foreignCyr++;
            if ((info & 4) !== 0) ruUnique++;
            if ((info & 8) !== 0) ukUnique++;
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_CYR) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_CYR; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_CYR;
            if (cjkRun >= 2 && cyrRun === 0 && cutCount < cutCap) {
                cutBuf[cutCount++] = i;
            }
            cyrRun++;
            cjkRun = 0;
            pendingLatinApos = false;
            prevInLatin = false;
            prevInCyr = true;
            if (lLen > 0) lNeedSpace = true;
            if (cLetters < maxChars && cLen < cCap) {
                if (cLen === 0) cBuf[cLen++] = 32;
                if (cNeedSpace) {
                    cBuf[cLen++] = 32;
                    cNeedSpace = false;
                }
                if (cLen < cCap) {
                    cBuf[cLen++] = CYR_LOWER[cp - CYR_BASE];
                    cLetters++;
                }
                // 紧循环：连续西里尔字母词
                let j = i + 1;
                const writeBudget = Math.min(end, j + (maxChars - cLetters), j + (cCap - cLen));
                while (j < writeBudget) {
                    const c2 = text.charCodeAt(j);
                    if (c2 < CYR_BASE || c2 > 0x04FF) break;
                    const i2 = CYR_INFO[c2 - CYR_BASE];
                    if (i2 === 0) break;
                    cyr++;
                    letters++;
                    if ((i2 & 2) === 0) foreignCyr++;
                    if ((i2 & 4) !== 0) ruUnique++;
                    if ((i2 & 8) !== 0) ukUnique++;
                    cBuf[cLen++] = CYR_LOWER[c2 - CYR_BASE];
                    cLetters++;
                    j++;
                }
                const run = j - (i + 1);
                if (run > 0) { cyrRun += run; i = j - 1; }
            }
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (isHanBMP(cp)) {
            if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
            letters++;
            han++;
            const hf = classifyHanFeature(cp);
            if (hf === 1) hasCantonese = true;
            else if (hf === 2) hasClassicalZh = true;
            else if (hf === 3) hasModernZh = true;
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_CJK) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_CJK; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_CJK;
            if (cyrRun >= 2 && cjkRun === 0 && cutCount < cutCap) {
                cutBuf[cutCount++] = i;
            }
            cjkRun++;
            cyrRun = 0;
            pendingLatinApos = false;
            prevInWord = false;
            prevInLatin = false;
            prevInCyr = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            if (hLen < hCap) {
                hBuf[hLen++] = cp;
                // 紧循环：连续常用 BMP 汉字 (0x4E00..0x9FFF)
                let j = i + 1;
                const writeBudget = Math.min(end, j + (hCap - hLen));
                while (j < writeBudget) {
                    const c2 = text.charCodeAt(j);
                    if (c2 < 0x4E00 || c2 > 0x9FFF) break;
                    letters++;
                    han++;
                    const hf2 = classifyHanFeature(c2);
                    if (hf2 === 1) hasCantonese = true;
                    else if (hf2 === 2) hasClassicalZh = true;
                    else if (hf2 === 3) hasModernZh = true;
                    hBuf[hLen++] = c2;
                    j++;
                }
                const run = j - (i + 1);
                if (run > 0) { cjkRun += run; i = j - 1; }
            }
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (isKanaBMP(cp)) {
            if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
            letters++;
            kana++;
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_CJK) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_CJK; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_CJK;
            if (cyrRun >= 2 && cjkRun === 0 && cutCount < cutCap) {
                cutBuf[cutCount++] = i;
            }
            cjkRun++;
            cyrRun = 0;
            pendingLatinApos = false;
            prevInWord = false;
            prevInLatin = false;
            prevInCyr = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            // 紧循环：连续平/片假名
            let j = i + 1;
            while (j < end) {
                const c2 = text.charCodeAt(j);
                if (!isKanaBMP(c2)) break;
                j++;
            }
            const run = j - (i + 1);
            if (run > 0) { letters += run; kana += run; cjkRun += run; i = j - 1; }
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (isHangulBMP(cp)) {
            if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
            letters++;
            hangul++;
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_CJK) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_CJK; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_CJK;
            if (cyrRun >= 2 && cjkRun === 0 && cutCount < cutCap) {
                cutBuf[cutCount++] = i;
            }
            cjkRun++;
            cyrRun = 0;
            pendingLatinApos = false;
            prevInWord = false;
            prevInLatin = false;
            prevInCyr = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            // 紧循环：连续谚文音节 (0xAC00..0xD7A3)
            let j = i + 1;
            while (j < end) {
                const c2 = text.charCodeAt(j);
                if (c2 < 0xAC00 || c2 > 0xD7A3) break;
                j++;
            }
            const run = j - (i + 1);
            if (run > 0) { letters += run; hangul += run; cjkRun += run; i = j - 1; }
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (isCjkSentEnd(cp)) {
            pendingLatinApos = false;
            prevInWord = false;
            prevInLatin = false;
            prevInCyr = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            cjkRun = 0;
            cyrRun = 0;
            if (prevWasLetter) {
                sentPending = true;
                sentCutAt = i + 1;
                pendingSpaceForSent = false;
            }
            prevWasLetter = false;
            prevWasDigit = false;
            continue;
        }

        if (isExtraLatinLetterBMP(cp)) {
            letters++;
            latin++;
            // 德语大写 ẞ (U+1E9E) 属于合法 6 拉丁语字母，不计 foreignLat，小写写入 ß (U+00DF)
            if (cp === 0x1E9E) {
                if (!prevInWord) { wordCount++; prevInWord = true; }
                if (!prevInLatin) { latinWords++; prevInLatin = true; }
                if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_LATIN) {
                    if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_LATIN; }
                    else edge = -1;
                    edgeCount++;
                }
                lastScript = SCRIPT_LATIN;
                cjkRun = 0;
                cyrRun = 0;
                prevInCyr = false;
                if (cLen > 0) cNeedSpace = true;
                if (lLetters < maxChars && lLen < lCap) {
                    if (lLen === 0) lBuf[lLen++] = 32;
                    if (pendingLatinApos) {
                        if (lLen + 2 <= lCap) { lBuf[lLen++] = 39; hasApostrophe = true; }
                        pendingLatinApos = false;
                    } else if (lNeedSpace) {
                        lBuf[lLen++] = 32;
                        lNeedSpace = false;
                    }
                    if (lLen < lCap) {
                        lBuf[lLen++] = 0x00DF;
                        lLetters++;
                    }
                } else {
                    pendingLatinApos = false;
                }
                prevWasLetter = true;
                prevWasDigit = false;
                continue;
            }
            foreignLat++;
            if (!prevInWord) { wordCount++; prevInWord = true; }
            if (!prevInLatin) { latinWords++; prevInLatin = true; }
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_LATIN) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_LATIN; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_LATIN;
            cjkRun = 0;
            cyrRun = 0;
            prevInCyr = false;
            prevInLatin = false;
            pendingLatinApos = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (isCyrillicExtBMP(cp)) {
            letters++;
            cyr++;
            foreignCyr++;
            if (!prevInWord) { wordCount++; prevInWord = true; }
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_CYR) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_CYR; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_CYR;
            cyrRun++;
            cjkRun = 0;
            pendingLatinApos = false;
            prevInLatin = false;
            prevInCyr = true;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        if (isForeignScriptBMP(cp)) {
            if (sentPending && cutCount < cutCap) { cutBuf[cutCount++] = sentCutAt; sentPending = false; }
            letters++;
            foreignScript++;
            if (lastScript !== SCRIPT_NONE && lastScript !== SCRIPT_OTHER) {
                if (edgeCount === 0) { edge = i; edgeLeft = lastScript; edgeRight = SCRIPT_OTHER; }
                else edge = -1;
                edgeCount++;
            }
            lastScript = SCRIPT_OTHER;
            if (!prevInWord) { wordCount++; prevInWord = true; }
            cjkRun = 0;
            cyrRun = 0;
            pendingLatinApos = false;
            prevInLatin = false;
            prevInCyr = false;
            if (lLen > 0) lNeedSpace = true;
            if (cLen > 0) cNeedSpace = true;
            prevWasLetter = true;
            prevWasDigit = false;
            continue;
        }

        pendingLatinApos = false;
        prevInWord = false;
        prevInLatin = false;
        prevInCyr = false;
        if (lLen > 0) lNeedSpace = true;
        if (cLen > 0) cNeedSpace = true;
        cjkRun = 0;
        cyrRun = 0;
        prevWasLetter = false;
        prevWasDigit = false;
    }

    if (lLen > 0 && lBuf[lLen - 1] !== 32) lBuf[lLen++] = 32;
    if (cLen > 0 && cBuf[cLen - 1] !== 32) cBuf[cLen++] = 32;

    out.letters = letters;
    out.latin = latin;
    out.cyr = cyr;
    out.han = han;
    out.kana = kana;
    out.hangul = hangul;
    out.foreignScript = foreignScript;
    out.foreignLat = foreignLat;
    out.foreignCyr = foreignCyr;
    out.ruUnique = ruUnique;
    out.ukUnique = ukUnique;
    out.wordCount = wordCount;
    out.latinWords = latinWords;
    out.hasApostrophe = hasApostrophe;
    out.hasCantonese = hasCantonese;
    out.hasClassicalZh = hasClassicalZh;
    out.hasModernZh = hasModernZh;
    out.hasCombining = false;
    out.latBufLen = lLen;
    out.cyrBufLen = cLen;
    out.hanBufLen = hLen;
    out.cutCount = cutCount;
    out.edge = edgeCount === 1 ? edge : -1;
    out.edgeScriptLeft = edgeCount === 1 ? edgeLeft : SCRIPT_NONE;
    out.edgeScriptRight = edgeCount === 1 ? edgeRight : SCRIPT_NONE;
    out.start = start;
    out.end = end;
    finalizeScript(out);
    return out;
}

/**
 * 单趟零分配扫描 text.slice(start, end)。
 * 传入复用 out 容器时稳态零堆分配。
 */
export function scanText(text, start = 0, end = text.length, out = createScanResult(), maxChars = DEFAULT_MAX_CHARS) {
    return scanCore(text, start, end, out, maxChars, false);
}
