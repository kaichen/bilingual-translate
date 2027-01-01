"""从固定快照只取实际使用的 Parquet 行组，不安装下载的代码。"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import json
import subprocess
import sys
import tempfile

import pyarrow as pa
import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'language-v3'))
from training import V2, digest, key

ROOT = V2.parent / 'language-v4'
RAW = ROOT / 'raw'
SOURCES = json.loads((HERE / 'sources.json').read_bytes())
KNOWN = 'en de fr es it pt ru uk ja ko zh'.split()
UNKNOWN = sorted(SOURCES['shards'].keys() - set(KNOWN), key=lambda k: digest(k.encode()))


def cached(path, url, span, limit, download):
    if not path.exists():
        if not download:
            raise FileNotFoundError(path)
        data = subprocess.check_output([
            'curl', '-fsSL', '--proto', '=https', '--retry', '3', '--connect-timeout', '15', '--max-time', '120',
            '--max-filesize', str(limit), '--range', span, url])
        path.write_bytes(data)
    return path.read_bytes()


def metadata(lang, download, shard=None):
    url = ('https://huggingface.co/datasets/wikimedia/wikipedia/resolve/' +
           SOURCES['revision'] + '/' + (shard or SOURCES['shards'][lang]))
    cache = RAW / 'wiki'
    tail = cached(cache / (lang + '.footer'), url, '-65536', 65536, download)
    size = int.from_bytes(tail[-8:-4], 'little') + 8
    if not 8 < size < 4_000_000 or tail[-4:] != b'PAR1':
        raise ValueError('无效 Parquet 尾部 ' + lang)
    if size > len(tail):
        tail = cached(cache / (lang + '.meta'), url, f'-{size}', size, download)
    return url, pq.read_metadata(pa.BufferReader(b'PAR1' + tail[-size:]))


def block(lang, url, meta, index, download):
    group = meta.row_group(index)
    cols = [group.column(i) for i in range(group.num_columns)]
    offsets = [c.dictionary_page_offset if c.has_dictionary_page else c.data_page_offset for c in cols]
    start = min(offsets)
    end = max(offset + c.total_compressed_size for offset, c in zip(offsets, cols, strict=True))
    path = RAW / 'wiki' / f'{lang}-{index}.pages'
    data = cached(path, url, f'{start}-{end - 1}', end - start, download)
    if len(data) != end - start:
        raise ValueError('下载长度不符 ' + lang)
    # 保留原始列偏移，仅读本次范围。元数据已独立解析。
    with tempfile.TemporaryFile(dir=RAW) as stream:
        stream.seek(start)
        stream.write(data)
        stream.seek(0)
        table = pq.ParquetFile(stream, metadata=meta).read_row_group(index, columns=['url', 'text'])
    return table.to_pylist()


def paragraph(text):
    choices = (s.strip() for s in text.splitlines())
    valid = (s for s in choices if 140 <= len(s) <= 500 and '://' not in s and any(c.isalpha() for c in s))
    return min(valid, key=lambda s: digest(key(s).encode()), default=None)


def articles(lang, download):
    url, meta = metadata(lang, download)
    count = meta.num_row_groups
    start = int(digest(lang.encode())[:8], 16) % count
    known = lang in KNOWN
    if known and count < 2:
        raise ValueError('已知语种分片不足 ' + lang)
    fixed = None if known else 'de'[UNKNOWN.index(lang) % 2]
    seen, rows = set(), []
    for offset in range(2 if known else count):
        index = (start + offset) % count
        wave = fixed or 'de'[offset]
        for article in block(lang, url, meta, index, download):
            text = paragraph(article['text'])
            if not text or (wave, key(text)) in seen:
                continue
            seen.add((wave, key(text)))
            rows.append((wave, 'wiki' if known else 'unknown', article['url'],
                         'zh-Hans' if lang == 'zh' else lang, text))
        if fixed and len(rows) >= 120:
            break
    return rows


def prepare(lang):
    rows = articles(lang, True)
    print(lang, len(rows), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true', required=True)
    parser.add_argument('languages', nargs='*')
    args = parser.parse_args()
    (RAW / 'wiki').mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(prepare, args.languages or KNOWN + UNKNOWN))
