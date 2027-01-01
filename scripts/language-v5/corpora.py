"""生成分组语料并核验旧分区和最终分区摘要。只输出统计，不载入任何检测代码。"""
import argparse
from collections import defaultdict
import json
import subprocess

from articles import HERE, ROOT, V2, articles, digest
from prepare import ui
from open_articles import reserved
from corpus import CODES, key, unique
from media import catalogs

RAW = ROOT / 'raw'
NEWS = ['deu', 'fra', 'spa', 'ita', 'por', 'rus', 'ukr', 'jpn', 'kor', 'zho-CN']
OLD = {
    'known': '18176274569fbfec91945529968b14cb667dc21c460cdcc4de2bccf8cb372cc3',
    'other': '830aa0fb9fad1de9a9b1b2769210b11f28dae0afb892895138323d95259b78cc',
}


def files(download):
    RAW.mkdir(parents=True, exist_ok=True)
    for name, spec in json.loads((HERE / 'sources.json').read_bytes()).items():
        url = spec['url']
        path = RAW / name
        if download and not path.exists():
            cmd = (['gh', 'api', '-H', 'Accept: application/vnd.github.raw+json', url] if url.startswith('repos/')
                   else ['curl', '-fsSL', '--proto', '=https', '--retry', '3', '--max-time', '180', url])
            data = subprocess.check_output(cmd)
            if digest(data) != spec['sha256']:
                raise ValueError('来源变化 ' + name)
            path.write_bytes(data)
        if digest(path.read_bytes()) != spec['sha256']:
            raise ValueError('本地原件变化 ' + name)


def news():
    docs = (RAW / 'DOCUMENT_IDS.tsv').read_text().splitlines()
    tables = {'en': (RAW / 'newstest2019-src.eng.txt').read_text().splitlines()}
    for name in NEWS:
        tables[CODES[name.split('-')[0]]] = (RAW / ('newstest2019-ref.' + name + '.txt')).read_text().splitlines()
    for doc, *sentences in zip(docs, *tables.values(), strict=True):
        identifier = digest(doc.strip().encode())
        part = 'fg'[int(identifier, 16) % 2]
        for lang, text in zip(tables, sentences, strict=True):
            yield part + '/prose', 'prose', 'news/' + identifier[:32], lang, text


def history():
    texts, groups, ids = reserved()
    for name, sha in OLD.items():
        data = (V2.parent / 'language-v4/open' / (name + '.jsonl')).read_bytes()
        if digest(data) != sha:
            raise ValueError('补充开放集变化')
        for line in data.splitlines():
            row = json.loads(line)
            texts.add(key(row['text']))
            groups.add(row['group'])
    return texts, groups, ids


def candidates(download):
    for part, name in [('f', 'gnumeric'), ('g', 'gnucash')]:
        yield from ui(part, catalogs([RAW / (name + '.tar.xz')]))
    yield from news()
    yield from articles(download)


def path_for(part):
    return ROOT / ((part if part.startswith('open/') else 'sealed/' + part) + '.jsonl')


def prepare(download):
    files(download)
    texts, groups, ids = history()
    # v4 的历史分区只读取去重键。碰到已存在的句子时排除整组。
    def rows():
        for part, suite, group, lang, text in candidates(download):
            norm = key(text)
            if digest(norm.encode())[:32] in ids:
                texts.add(norm)
            yield part, suite, group, lang, text
    buckets = defaultdict(list)
    for part, suite, row in unique(rows(), texts):
        if row['group'] not in groups:
            buckets[part, row['lang']].append(row)
    banks = defaultdict(list)
    for (part, _), batch in sorted(buckets.items()):
        batch.sort(key=lambda r: r['id'])
        banks[part].extend(batch[:120] if part in ('f/unknown', 'g/unknown') else batch)
    expected = {'open/wiki', 'open/unknown', *(w + '/' + k for w in 'fg' for k in ('ui', 'prose', 'wiki', 'unknown'))}
    if banks.keys() != expected:
        raise ValueError('来源不完整')
    manifest = {}
    for part, rows in banks.items():
        data = ''.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n' for r in rows).encode()
        langs = {r['lang'] for r in rows}
        if not part.endswith('/unknown') and langs != set(CODES.values()):
            raise ValueError('已知语种不全 ' + part)
        spec = dict(size=len(rows), groups=len({r['group'] for r in rows}), languages=len(langs), sha256=digest(data))
        manifest[part] = spec
        print(part, spec['size'], spec['groups'], spec['languages'], spec['sha256'], flush=True)
        path = path_for(part)
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.read_bytes() != data:
            raise ValueError('分区内容变化 ' + part)
        if not path.exists():
            path.write_bytes(data)
    path = HERE / 'splits.json'
    if path.exists() and json.loads(path.read_bytes()) != manifest:
        raise ValueError('与已冻结的语料摘要不符')
    if not path.exists():
        path.write_text(json.dumps(manifest, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
