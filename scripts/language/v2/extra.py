"""只在备料时读取各分区的去重键。训练器仅能使用导出的训练文件。"""
import argparse
import json

from corpus import HERE, ROOT, digest, fetch, key, messages, unique, v1_keys


def prepare(download):
    raw = ROOT / 'raw'
    fetch(raw, download, 'training.json')
    reserved = v1_keys(ROOT)
    held_groups = set()
    for part, entries in json.loads((HERE / 'splits.json').read_bytes()).items():
        directory = ROOT / ('open' if part == 'open' else 'sealed/' + part)
        for name, spec in entries.items():
            data = (directory / f'{name}.jsonl').read_bytes()
            if digest(data) != spec['sha256']:
                raise ValueError(f'分区不符 {part}/{name}')
            for line in data.splitlines():
                row = json.loads(line)
                reserved.add(key(row['text']))
                held_groups.add(row['group'])
    archives = json.loads((HERE / 'training.json').read_bytes())
    rows = sorted((r for _, _, r in unique(messages(raw, archives), reserved)
                   if r['group'] not in held_groups), key=lambda r: r['id'])
    if not rows:
        raise ValueError('训练集为空')
    data = ''.join(json.dumps(r, separators=(',', ':'), ensure_ascii=False) + '\n' for r in rows).encode()
    (ROOT / 'open/train.jsonl').write_bytes(data)
    print(len(rows), len({r['group'] for r in rows}), len({r['lang'] for r in rows}), digest(data))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
