"""为 v4、v5 的开放文章提取相同规则的上下文。封存资料只用于排重。"""
from collections import defaultdict
import json

from dataset import HERE, ROOT, article_id, block, context, digest, history, key, metadata, path_for, save
from open_articles import KNOWN, projects
from corpora import OLD

NAMES = ['known', 'other', 'wiki', 'unknown']


def sources():
    specs = json.loads((HERE.parent / 'language-v5/splits.json').read_bytes())
    for name in NAMES:
        version = 4 if name in OLD else 5
        expected = OLD[name] if version == 4 else specs['open/' + name]['sha256']
        raw = (ROOT.parent / f'language-v{version}' / 'open' / (name + '.jsonl')).read_bytes()
        if digest(raw) != expected:
            raise ValueError('开放分区变化')
        yield name, {r['group']: r for r in map(json.loads, raw.splitlines())}


def exclusions():
    texts, _, ids = history()
    for name, spec in json.loads((HERE / 'splits.json').read_bytes()).items():
        data = path_for(name).read_bytes()
        if digest(data) != spec['sha256']:
            raise ValueError('后续文章摘要变化')
        for row in map(json.loads, data.splitlines()):
            ids.add(row['id'])
            ids.update(digest(key(s).encode())[:32] for s in row.get('neighbors', []))
    return texts, ids


def prepare():
    banks = dict(sources())
    texts, ids = exclusions()
    out = {k: {} for k in NAMES}
    owners = defaultdict(set)
    for code, (_, path) in projects(False).items():
        url, meta = metadata(code, False, path)
        count = meta.num_row_groups
        start = int(digest(code.encode())[:8], 16) % count
        used = set()
        for offset in (2, 5, 6):
            index = (start + offset) % count
            if index in used:
                continue
            used.add(index)
            known = code in KNOWN
            k = (('known' if known else 'other') if offset == 2 else ('wiki' if known else 'unknown'))
            for page in block(code, url, meta, index, False):
                row = banks[k].get(article_id(page['url']))
                if row is None:
                    continue
                parts = context(page['text'], row['text'])
                out[k][row['id']] = parts
                for part in parts:
                    owners[key(part)].add(k)
    summary = {}
    for name, results in out.items():
        if len(results) != len(banks[name]):
            raise ValueError('开放文章不全 ' + name)
        for doc_id, parts in results.items():
            results[doc_id] = [s for s in parts if key(s) not in texts and digest(key(s).encode())[:32] not in ids
                               and len(owners[key(s)]) == 1]
        data = json.dumps(results, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
        save(ROOT / 'open' / (name + '.json'), data)
        values = dict(size=len(results), neighbors=[sum(len(v) == n for v in results.values()) for n in range(3)],
                      sha256=digest(data))
        print(name, values, flush=True)
        summary[name] = values
    save(HERE / 'open.json', (json.dumps(summary, indent=2) + '\n').encode())


if __name__ == '__main__':
    prepare()
