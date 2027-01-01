"""同快照的开放百科诊断。只取既有开发语种，已知语言使用不同的行组。"""
from concurrent.futures import ThreadPoolExecutor
import argparse
import json
import subprocess

from prepare import HISTORY, article_id, exclude, unique
from wiki import HERE, KNOWN, RAW, ROOT, SOURCES, UNKNOWN, V2, block, digest, key, metadata, paragraph


def projects(download):
    inventory = RAW / 'wiki.json'
    if not inventory.exists() and download:
        url = 'https://huggingface.co/api/datasets/wikimedia/wikipedia/revision/' + SOURCES['revision']
        inventory.write_bytes(subprocess.check_output(['curl', '-fsSL', '--proto', '=https', url]))
    data = json.loads(inventory.read_bytes())
    if data['sha'] != SOURCES['revision']:
        raise ValueError('百科版本不符')
    languages = {json.loads(line)['lang'] for line in (V2 / 'open/unknown.jsonl').read_bytes().splitlines()}
    iso = {'be-x-old': 'be-tarask', 'zh-classical': 'lzh', 'roa-rup': 'rup'}
    for s in (RAW / 'iso.txt').read_text('utf-8-sig').splitlines():
        a, b, c, *_ = s.split('|')
        if c:
            iso[c] = b or a
    files = {}
    for item in data['siblings']:
        file = item['rfilename']
        if '/train-00000-' not in file:
            continue
        lang = file.split('/')[0].split('.')[-1]
        label = iso.get(lang, lang)
        if label in languages:
            files[lang] = label, file
    if not set(files).isdisjoint(UNKNOWN) or languages != {v[0] for v in files.values()}:
        raise ValueError('开放语种项目不符')
    files.update({k: ('zh-Hans' if k == 'zh' else k, SOURCES['shards'][k]) for k in KNOWN})
    return files


def read(project, download):
    lang, (label, file) = project
    url, meta = metadata(lang, download, file)
    known = lang in KNOWN
    if known and meta.num_row_groups < 3:
        raise ValueError('无法隔离行组')
    index = (int(digest(lang.encode())[:8], 16) + 2) % meta.num_row_groups
    name = 'known' if known else 'other'
    rows = []
    for article in block(lang, url, meta, index, download):
        text = paragraph(article['text'])
        if text:
            rows.append((name, name, article_id(article['url']), label, text))
    return rows


def reserved():
    texts, groups = exclude(HISTORY)
    ids = set()
    # 新分区只核对整体摘要和已生成的排重键。
    for part, spec in json.loads((HERE / 'splits.json').read_bytes()).items():
        data = (ROOT / ((part if part.startswith('open/') else 'sealed/' + part) + '.jsonl')).read_bytes()
        if digest(data) != spec['sha256']:
            raise ValueError('新分区变化 ' + part)
        for line in data.splitlines():
            row = json.loads(line)
            ids.add(row['id'])
            groups.add(row['group'])
    return texts, groups, ids


def prepare(download):
    files = projects(download)
    with ThreadPoolExecutor(max_workers=5) as pool:
        batches = list(pool.map(lambda item: read(item, download), files.items()))
    texts, groups, ids = reserved()
    for part in ['known', 'other']:
        raw = (row for batch in batches for row in batch if row[0] == part)
        rows = [r for _, _, r in unique(raw, texts) if r['group'] not in groups and r['id'] not in ids]
        rows.sort(key=lambda r: r['id'])
        data = ''.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n' for r in rows).encode()
        path = ROOT / ('open/' + part + '.jsonl')
        if path.exists() and path.read_bytes() != data:
            raise ValueError('开放集变化 ' + part)
        if not path.exists():
            path.write_bytes(data)
        print(part, len(rows), len({r['lang'] for r in rows}), digest(data))
        texts.update(key(r['text']) for r in rows)
        groups.update(r['group'] for r in rows)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
