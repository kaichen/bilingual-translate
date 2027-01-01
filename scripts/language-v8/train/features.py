"""v8 共享特征提取、FNV-1a 哈希与二进制权重格式常量（严格对齐看板 #11 契约，与 JS 逐 bit 一致）。"""
from __future__ import annotations

import struct
import unicodedata

MAGIC = b'BTV8'
VERSION = 1
HEADER_SIZE = 256
MAX_BYTES = 262144  # 256 KiB 硬上限
MAX_CHARS = 160     # 训练与推理共享字母数封顶

LATIN_LANGS = ('en', 'fr', 'de', 'es', 'it', 'pt')
CYR_LANGS = ('ru', 'uk')       # +logit = ru, -logit = uk
HAN_LANGS = ('zh-Hans', 'ja')  # +logit = zh-Hans, -logit = ja
BITSET_LANGS = ('en', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'uk')

BITSET_KIND_WORD = 0
BITSET_KIND_TRIGRAM = 1
BITSET_KIND_FREQUENT = 2
BITSET_BITS = 65536
BITSET_BYTES = BITSET_BITS // 8  # 8192

CHAR_SEED = 2166136261  # 0x811C9DC5
WORD_SEED = 2246822519  # 0x85EBCA77
FNV_PRIME = 16777619    # 0x01000193


def is_latin(cp: int) -> bool:
    if 0x0061 <= cp <= 0x007A or 0x0041 <= cp <= 0x005A:
        return True
    if 0x00C0 <= cp <= 0x00FF:
        return cp != 0x00D7 and cp != 0x00F7
    return 0x0100 <= cp <= 0x024F


def is_cyrillic(cp: int) -> bool:
    return 0x0400 <= cp <= 0x04FF


def is_han(cp: int) -> bool:
    return (0x3400 <= cp <= 0x4DBF) or (0x4E00 <= cp <= 0x9FFF) or (0xF900 <= cp <= 0xFAFF)


def is_kana(cp: int) -> bool:
    return (0x3040 <= cp <= 0x30FF) or (0x31F0 <= cp <= 0x31FF) or (0xFF66 <= cp <= 0xFF9F)


def is_hangul(cp: int) -> bool:
    return (0xAC00 <= cp <= 0xD7AF) or (0x1100 <= cp <= 0x11FF) or (0x3130 <= cp <= 0x318F)


def normalize_text(text: str) -> str:
    """按需 NFC + U+0130->'i' + U+2019/U+02BC->"'" + 小写（与 JS scanner 逐码点一致）。"""
    has_combining = False
    for ch in text:
        o = ord(ch)
        if 0x0300 <= o <= 0x036F:
            has_combining = True
            break
    if has_combining:
        text = unicodedata.normalize('NFC', text)
    if '\u0130' in text:
        text = text.replace('\u0130', 'i')
    if '\u2019' in text:
        text = text.replace('\u2019', "'")
    if '\u02BC' in text:
        text = text.replace('\u02BC', "'")
    return text.lower()


def fnv_step(h: int, cp: int) -> int:
    return ((h ^ cp) * FNV_PRIME) & 0xFFFFFFFF


def fnv_mix(h: int) -> int:
    return (h ^ (h >> 16)) & 0xFFFFFFFF


def build_lat_stream(text: str, max_chars: int = MAX_CHARS) -> list[int]:
    """构建规范化 Latin 流 ' ' + w1 + ' ' + ... + ' '，仅保留前后均为 Latin 字母的单个词内撇号，最多 max_chars 个字母。"""
    norm = normalize_text(text)
    cps = [ord(ch) for ch in norm]
    n = len(cps)
    stream: list[int] = [32]
    letters = 0
    in_word = False
    for i, cp in enumerate(cps):
        if is_latin(cp):
            if letters >= max_chars:
                break
            stream.append(cp)
            letters += 1
            in_word = True
        elif cp == 0x27 and in_word and letters < max_chars and (i + 1 < n) and is_latin(cps[i + 1]):
            stream.append(0x27)
        else:
            if in_word:
                stream.append(32)
                in_word = False
    if letters == 0:
        return []
    if stream[-1] != 32:
        stream.append(32)
    return stream


def build_cyr_stream(text: str, max_chars: int = MAX_CHARS) -> list[int]:
    """构建规范化 Cyrillic 流 ' ' + w1 + ' ' + ... + ' '，最多 max_chars 个字母。"""
    norm = normalize_text(text)
    stream: list[int] = [32]
    letters = 0
    in_word = False
    for ch in norm:
        cp = ord(ch)
        if is_cyrillic(cp):
            if letters >= max_chars:
                break
            stream.append(cp)
            letters += 1
            in_word = True
        elif in_word:
            stream.append(32)
            in_word = False
    if letters == 0:
        return []
    if stream[-1] != 32:
        stream.append(32)
    return stream


def build_han_stream(text: str, max_chars: int = MAX_CHARS) -> list[int]:
    """构建规范化 Han 流（无空格连续），最多 max_chars 个汉字。"""
    stream: list[int] = []
    for ch in text:
        cp = ord(ch)
        if is_han(cp):
            stream.append(cp)
            if len(stream) >= max_chars:
                break
    return stream


def _extract_from_stream(stream: list[int], char_buckets: int, word_buckets: int) -> tuple[list[int], list[int]]:
    if not stream:
        return [], []
    char_mask = char_buckets - 1
    word_mask = word_buckets - 1
    char_ids: list[int] = []
    n = len(stream)
    for i in range(n):
        h = CHAR_SEED
        end = i + 4 if i + 4 < n else n
        for j in range(i, end):
            cp = stream[j]
            h = fnv_step(h, cp)
            if j > i or cp != 32:
                char_ids.append(fnv_mix(h) & char_mask)
    word_ids: list[int] = []
    i = 0
    while i < n:
        if stream[i] == 32:
            i += 1
            continue
        j = i
        while j < n and stream[j] != 32:
            j += 1
        lw = j - i
        if 2 <= lw <= 24:
            h = WORD_SEED
            for k in range(i, j):
                h = fnv_step(h, stream[k])
            word_ids.append(fnv_mix(h) & word_mask)
        i = j + 1
    return char_ids, word_ids


def extract_latin_features(
    text: str,
    char_buckets: int = 16384,
    word_buckets: int = 4096,
    max_chars: int = MAX_CHARS,
) -> tuple[list[int], list[int]]:
    return _extract_from_stream(build_lat_stream(text, max_chars), char_buckets, word_buckets)


def extract_cyr_features(
    text: str,
    char_buckets: int = 8192,
    word_buckets: int = 8192,
    max_chars: int = MAX_CHARS,
) -> tuple[list[int], list[int]]:
    return _extract_from_stream(build_cyr_stream(text, max_chars), char_buckets, word_buckets)


def extract_han_features(
    text: str,
    char_buckets: int = 16384,
    max_chars: int = MAX_CHARS,
) -> list[int]:
    """按 #11 契约：从无空格连续 hanBuf（最多 160 字）提取 1..3 元 n-gram。"""
    stream = build_han_stream(text, max_chars)
    if not stream:
        return []
    char_mask = char_buckets - 1
    ids: list[int] = []
    n = len(stream)
    for i in range(n):
        h = CHAR_SEED
        end = i + 3 if i + 3 < n else n
        for j in range(i, end):
            h = fnv_step(h, stream[j])
            ids.append(fnv_mix(h) & char_mask)
    return ids


def extract_bitset_ids(text: str, script: str, max_chars: int = MAX_CHARS) -> tuple[list[int], list[int]]:
    """按 #11 契约：对 latBuf/cyrBuf 按空格(32)和撇号(39)分词，用 SEED_CHAR 哈希整词与 ' '+word+' ' 3-gram。"""
    stream = build_lat_stream(text, max_chars) if script == 'latin' else build_cyr_stream(text, max_chars)
    word_ids: list[int] = []
    tri_ids: list[int] = []
    n = len(stream)
    i = 0
    while i < n:
        if stream[i] == 32 or stream[i] == 39:
            i += 1
            continue
        j = i
        while j < n and stream[j] != 32 and stream[j] != 39:
            j += 1
        lw = j - i
        if lw >= 1:
            h = CHAR_SEED
            for k in range(i, j):
                h = fnv_step(h, stream[k])
            word_ids.append(fnv_mix(h) & 65535)
            # padded stream: [32, ...word, 32], length lw + 2
            total = lw + 2
            for p in range(total - 2):
                ht = CHAR_SEED
                for t in range(3):
                    idx = p + t
                    cp = 32 if (idx == 0 or idx == total - 1) else stream[i + idx - 1]
                    ht = fnv_step(ht, cp)
                tri_ids.append(fnv_mix(ht) & 65535)
        i = j + 1
    return word_ids, tri_ids


def pack_header(
    *,
    total_bytes: int,
    latin_char_buckets: int,
    latin_char_offset: int,
    latin_word_buckets: int,
    latin_word_offset: int,
    cyr_char_buckets: int,
    cyr_char_offset: int,
    cyr_word_buckets: int,
    cyr_word_offset: int,
    han_char_buckets: int,
    han_char_offset: int,
    bitset_count: int,
    bitset_offset: int,
    bitset_meta_offset: int,
    latin_char_scales: list[float],
    latin_word_scales: list[float],
    latin_bias: list[float],
    cyr_char_scale: float,
    cyr_word_scale: float,
    cyr_bias: float,
    han_char_scale: float,
    han_bias: float,
    max_chars: int = MAX_CHARS,
    flags: int = 0,
) -> bytes:
    buf = bytearray(HEADER_SIZE)
    buf[0:4] = MAGIC
    struct.pack_into(
        '<16I',
        buf,
        4,
        VERSION,
        total_bytes,
        flags,
        latin_char_buckets,
        latin_char_offset,
        latin_word_buckets,
        latin_word_offset,
        cyr_char_buckets,
        cyr_char_offset,
        cyr_word_buckets,
        cyr_word_offset,
        han_char_buckets,
        han_char_offset,
        bitset_count,
        bitset_offset,
        bitset_meta_offset,
    )
    struct.pack_into('<6f', buf, 0x44, *latin_char_scales)
    struct.pack_into('<6f', buf, 0x5C, *latin_word_scales)
    struct.pack_into('<6f', buf, 0x74, *latin_bias)
    struct.pack_into('<3f', buf, 0x8C, cyr_char_scale, cyr_word_scale, cyr_bias)
    struct.pack_into('<2f', buf, 0x98, han_char_scale, han_bias)
    struct.pack_into('<I', buf, 0xA0, max_chars)
    return bytes(buf)
