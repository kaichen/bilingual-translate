"""清点历史输入，绑定文章上下文，再一次性封存两批独立资料。"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import json

from documents import HERE, ROOT, digest, files, interfaces, pud, save
from passages import CODES, KNOWN, article_id, block, key, metadata, paragraph, partitions
from passages import path_for as previous, reserved, unique


def history():
    texts, groups, ids = reserved()
    for file in ('samples.json', 'articles.json'):
        specs = json.loads((HERE.parent / 'language-v6' / file).read_bytes())
        for name, spec in specs.items():
            if name.startswith('masked-'):
                continue
            data = previous(name).read_bytes()
            if digest(data) != spec['sha256']:
                raise ValueError('历史资料变化 ' + name)
            for row in map(json.loads, data.splitlines()):
                ids.add(row['id'])
                groups.add(row['group'])
    return texts, groups, ids


def context(body, target):
    rows = [t.strip() for t in body.splitlines()]
    at = rows.index(target)
    candidates = [j for j, t in enumerate(rows) if j != at and len(t) >= 68 and '://' not in t
                  and key(t) != key(target) and sum(c.isalpha() for c in t) >= 50]
    if not candidates:
        return []
    first = candidates[0]
    positions = [first]
    rest = [i for i in candidates[1:] if key(rows[i]) != key(rows[first])]
    if rest:
        positions.append(min(rest, key=lambda j: abs(j - at)))
    return [rows[j][:224] for j in positions]


def sample(spec, groups, download):
    code, lang, path, old = spec
    if not old and code not in KNOWN:
        return []
    url, meta = metadata(code, download, path)
    count = meta.num_row_groups
    start = int(digest(code.encode())[:8], 16) % count
    if not old and count < 11:
        raise ValueError('已知语言缺少分区')
    plan = [('j' if old == 'f' else 'k', i + 11) for i in range(count)] if old else [('j', 9), ('k', 10)]
    suite = 'unknown' if old else 'wiki'
    rows = []
    for wave, offset in plan:
        for page in block(code, url, meta, (start + offset) % count, download):
            group = article_id(page['url'])
            if group in groups:
                continue
            text = paragraph(page['text'])
            if text:
                rows.append((wave + '/' + suite, suite, group, lang, text, context(page['text'], text)))
        if old and len(rows) >= 120:
            break
    return rows


def path_for(name):
    return ROOT / 'sealed' / (name + '.jsonl')


def store(name, rows):
    data = ''.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n' for r in rows).encode()
    save(path_for(name), data)
    summary = dict(size=len(rows), groups=len({r['group'] for r in rows}),
                   languages=len({r['lang'] for r in rows}), sha256=digest(data))
    if name.endswith(('/wiki', '/unknown')):
        summary['neighbors'] = [sum(len(r['neighbors']) == i for r in rows) for i in range(3)]
    print(name, summary, flush=True)
    return summary


def prepare(download):
    sources = files(download)
    texts, groups, ids = history()
    neighbors = {}

    def records():
        yield from interfaces(sources)
        yield from pud(sources)
        with ThreadPoolExecutor(max_workers=4) as pool:
            for batch in pool.map(lambda x: sample(x, groups, download), partitions(download)):
                for part, suite, group, label, text, context_rows in batch:
                    neighbors[group] = context_rows
                    yield part, suite, group, label, text

    def clean():
        for row in records():
            norm = key(row[-1])
            if digest(norm.encode())[:32] in ids:
                texts.add(norm)
            yield row

    bins, banks = defaultdict(list), defaultdict(list)
    for part, _, row in unique(clean(), texts):
        if row['group'] not in groups:
            bins[part, row['lang']].append(row)
    for (part, _), rows in sorted(bins.items()):
        rows.sort(key=lambda r: r['id'])
        banks[part].extend(rows[:120] if part.endswith('/unknown') else rows)
    if banks.keys() != {w + '/' + k for w in 'jk' for k in ('ui', 'prose', 'wiki', 'unknown')}:
        raise ValueError('新分区缺失')
    # 邻段不能带入其他分区的正文。冲突只移除上下文，不改变主样本。
    ids.update(row['id'] for rows in banks.values() for row in rows)
    owners = defaultdict(set)
    for part, rows in banks.items():
        for row in rows:
            for extra in neighbors.get(row['group'], []):
                owners[key(extra)].add(part)
    summary = {}
    for part, rows in banks.items():
        if not part.endswith('/unknown'):
            known = set(CODES.values()) - ({'uk'} if part.endswith('/prose') else set())
            if known != {r['lang'] for r in rows}:
                raise ValueError('语种缺失 ' + part)
        if part.endswith(('/wiki', '/unknown')):
            for row in rows:
                row['neighbors'] = [s for s in neighbors[row['group']]
                                    if key(s) not in texts and digest(key(s).encode())[:32] not in ids
                                    and len(owners[key(s)]) == 1]
        summary[part] = store(part, rows)
    save(HERE / 'splits.json', (json.dumps(summary, indent=2) + '\n').encode())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
