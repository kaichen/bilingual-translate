"""只把历史分区用于校验和排重。新文章先确定分区，再与模型隔离地生成两份匿名输入。"""
from concurrent.futures import ThreadPoolExecutor
from collections import defaultdict
import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'language-v5'))
from articles import KNOWN, V2, article_id, block, digest, metadata, paragraph, partitions
from corpora import CODES, history, key, path_for as old_path, unique

ROOT = V2.parent / 'language-v6'
RAW = ROOT / 'raw'
PREVIOUS = HERE.parent / 'language-v5'


def reserved():
    texts, groups, ids = history()
    for name, spec in json.loads((PREVIOUS / 'splits.json').read_bytes()).items():
        data = old_path(name).read_bytes()
        if digest(data) != spec['sha256']:
            raise ValueError('历史分区不符 ' + name)
        for line in data.splitlines():
            item = json.loads(line)
            groups.add(item['group'])
            ids.add(item['id'])
    return texts, groups, ids


def sample(project, download, groups):
    code, label, path, batch = project
    if not batch and code not in KNOWN:
        return []
    url, meta = metadata(code, download, path)
    count = meta.num_row_groups
    start = int(digest(code.encode())[:8], 16) % count
    if batch:
        plan = [('h' if batch == 'f' else 'i', j + 7) for j in range(count)]
    else:
        if count < 9:
            raise ValueError('缺少独立已知语种行组')
        plan = [('h', 7), ('i', 8)]
    rows = []
    suite = 'unknown' if batch else 'wiki'
    for wave, offset in plan:
        index = (start + offset) % count
        for page in block(code, url, meta, index, download):
            group = article_id(page['url'])
            if group in groups:
                continue
            text = paragraph(page['text'])
            if text:
                rows.append((wave + '/' + suite, suite, group, label, text))
        if batch and len(rows) >= 32:
            break
    return rows


def pages(download, groups):
    with ThreadPoolExecutor(max_workers=4) as pool:
        for rows in pool.map(lambda spec: sample(spec, download, groups), partitions(download)):
            yield from rows


def path_for(name):
    return ROOT / 'sealed' / (name + '.jsonl')


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError('拒绝覆盖已存在的资料 ' + str(path))
    else:
        with path.open('xb') as out:
            out.write(data)


def record(name, rows):
    data = ''.join(json.dumps(row, ensure_ascii=False, separators=(',', ':')) + '\n' for row in rows).encode()
    spec = dict(size=len(rows), groups=len({r['group'] for r in rows}),
                languages=len({r['lang'] for r in rows}), sha256=digest(data))
    save(path_for(name), data)
    print(name, spec, flush=True)
    return spec


def ordered(rows, side):
    return sorted(rows, key=lambda r: digest(('passage-' + side + '-' + r['id']).encode()))


def masked(rows, side):
    data = ''.join(str(i) + '\t' + row['text'] + '\n'
                   for i, row in enumerate(ordered(rows, side), 1)).encode()
    if len(data.splitlines()) != len(rows):
        raise ValueError('段落中存在额外换行')
    return data


def prepare(download):
    texts, groups, ids = reserved()

    def clean():
        for row in pages(download, groups):
            norm = key(row[-1])
            if digest(norm.encode())[:32] in ids:
                texts.add(norm)
            yield row

    bins = defaultdict(list)
    for part, _, item in unique(clean(), texts):
        bins[part, item['lang']].append(item)
    banks = defaultdict(list)
    for (part, _), rows in sorted(bins.items()):
        cap = 32 if part.endswith('/unknown') else 240
        banks[part].extend(sorted(rows, key=lambda r: r['id'])[:cap])
    if banks.keys() != {w + '/' + k for w in 'hi' for k in ('wiki', 'unknown')}:
        raise ValueError('百科分区不完整')
    spec = {part: record(part, rows) for part, rows in banks.items()}
    listing = [row for rows in banks.values() for row in rows]
    for side in 'ab':
        data = masked(listing, side)
        save(ROOT / 'masked' / (side + '.txt'), data)
        spec['masked-' + side] = dict(size=len(listing), sha256=digest(data))
        print('masked', side, len(listing), digest(data))
    save(HERE / 'articles.json', (json.dumps(spec, indent=2) + '\n').encode())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
