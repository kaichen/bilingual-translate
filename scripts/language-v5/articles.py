"""复用 v4 固定版本的元数据和分段规则，不载入推断代码或旧的逐例测试结果。"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys

import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'language-v4'))
from open_articles import projects
from prepare import article_id
from wiki import KNOWN, RAW, SOURCES, UNKNOWN, V2, block, digest, metadata, paragraph
from corpus import CODES

ROOT = V2.parent / 'language-v5'


def partitions(download):
    opened = projects(download)
    train = V2 / 'raw/wiki-train.parquet'
    if digest(train.read_bytes()) != '816e63cff8d7d3da5d9a2aaab68527f9d28e9efd22dab45ca0a9b9517c52ecea':
        raise ValueError('WiLI 元数据版本不符')
    info = json.loads(pq.ParquetFile(train).schema_arrow.metadata[b'huggingface'])
    labels = set(info['info']['features']['label']['names']) - set(CODES)
    labels.difference_update(label for label, _ in opened.values())
    iso = {'be-x-old': 'be-tarask', 'zh-classical': 'lzh', 'roa-rup': 'rup'}
    for line in (RAW / 'iso.txt').read_text('utf-8-sig').splitlines():
        a, b, c, *_ = line.split('|')
        if c:
            iso[c] = b or a
    inventory = json.loads((RAW / 'wiki.json').read_bytes())
    if inventory['sha'] != SOURCES['revision']:
        raise ValueError('百科版本不符')
    fresh = {}
    for item in inventory['siblings']:
        file = item['rfilename']
        if '/train-00000-' not in file:
            continue
        lang = file.split('/')[0].split('.')[-1]
        label = iso.get(lang, lang)
        if label in labels and lang not in UNKNOWN and lang not in opened:
            fresh[lang] = label, file
    unseen = {x[0] for x in fresh.values()}
    if len(fresh) != 162 or len(unseen) != 162 or any(int(digest(l.encode())[:8], 16) % 4 == 0 for l in unseen):
        raise ValueError('未见语种与历史开放项目冲突')
    for code, (label, path) in opened.items():
        yield code, label, path, None
    for i, code in enumerate(sorted(fresh, key=lambda s: digest(s.encode()))):
        yield code, *fresh[code], 'fg'[i % 2]


def sample(project, download):
    code, label, path, held = project
    url, meta = metadata(code, download, path)
    count = meta.num_row_groups
    known = code in KNOWN
    if known and count < 7:
        raise ValueError('已知行组不足')
    start = int(digest(code.encode())[:8], 16) % count
    if held:
        plan = ((held, n) for n in range(count))
    else:
        plan = [('open', 5), ('open', 6)]
        if known:
            plan += [('f', 3), ('g', 4)]
    used, rows = set(), []
    for wave, offset in plan:
        index = (start + offset) % count
        if index in used or (not held and index == (start + 2) % count):
            continue
        used.add(index)
        suite = 'wiki' if known else 'unknown'
        for page in block(code, url, meta, index, download):
            text = paragraph(page['text'])
            if text:
                rows.append((wave + '/' + suite, suite, article_id(page['url']), label, text))
        if held and len(rows) >= 120:
            break
    return rows


def articles(download=False):
    with ThreadPoolExecutor(max_workers=5) as pool:
        batches = pool.map(lambda x: sample(x, download), partitions(download))
        for batch in batches:
            yield from batch


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    args = parser.parse_args()
    print('采样数', sum(1 for _ in articles(args.fetch)))
