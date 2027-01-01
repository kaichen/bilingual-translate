"""仅备料时读取评测分区做排重。权重拟合只读开放训练输出。"""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'language/v2'))
from corpus import ROOT as V2, digest, fetch, key, v1_keys

ROOT = V2.parent / 'language-v3'
V2_TRAIN = '32801394cc7e577e712dd4375cdedb49a254396fadc11a0f16a121fa8309affa'


def reserved():
    texts, groups = v1_keys(V2), set()
    specs = json.loads((HERE.parent / 'language/v2/splits.json').read_bytes())
    specs['open']['train'] = {'sha256': V2_TRAIN}
    for part, suites in specs.items():
        folder = V2 / ('open' if part == 'open' else 'sealed/' + part)
        for name, info in suites.items():
            data = (folder / f'{name}.jsonl').read_bytes()
            if digest(data) != info['sha256']:
                raise ValueError('分区摘要不符 ' + part + '/' + name)
            for line in data.splitlines():
                row = json.loads(line)
                texts.add(key(row['text']))
                groups.add(row['group'])
    return texts, groups


def kde(raw):
    for file in json.loads((HERE / 'kde.json').read_bytes()):
        pair = file[5:-8]
        code = next(x for x in pair.split('-') if x != 'en')
        lang = 'zh-Hans' if code == 'zh_CN' else code
        with ZipFile(raw / file) as archive:
            stem = 'KDE4.' + pair + '.'
            with archive.open(stem + 'en') as en, archive.open(stem + code) as other:
                for a, b in zip(en, other, strict=True):
                    yield a.decode().strip(), lang, b.decode().strip()


def clean(text):
    return ' '.join(text.replace('&', '').replace('_', ' ').split())


def filter_pairs(pairs, excluded, groups):
    # 同一英文原句关联的所有语对共用一个组。先标记全部重叠组，再过滤格式噪声和跨语言同形词。
    blocked, seen, ambiguous = set(), {}, set()
    for raw, lang, translation in pairs:
        english, other = clean(raw), clean(translation)
        left, right = key(english), key(other)
        group = 'ui/' + digest(left.encode())[:32]
        if group in groups or left in excluded or right in excluded:
            blocked.add(group)
        if group in blocked or left == right or re.search(r'[:/]/|[%$@<>{}|]|_TRANSLATORS', raw + translation):
            continue
        for code, text, norm in [('en', english, left), (lang, other, right)]:
            if not 2 <= len(text) <= 500 or not any(c.isalpha() for c in text):
                continue
            if norm in seen:
                if seen[norm][0] != code:
                    ambiguous.add(norm)
            else:
                seen[norm] = code, text, group
    for norm, (code, text, group) in seen.items():
        if group not in blocked and norm not in ambiguous:
            yield dict(lang=code, group=group, text=text)


def materialize(rows, path):
    counts = Counter()
    groups = set()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('wb') as stream:
        for row in rows:
            counts[row['lang']] += 1
            groups.add(row['group'])
            stream.write((json.dumps(row, ensure_ascii=False, separators=(',', ':')) + '\n').encode())
    return dict(size=counts.total(), groups=len(groups), languages=dict(counts), sha256=digest(path.read_bytes()))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    args = parser.parse_args()
    raw = ROOT / 'raw'
    fetch(raw, args.fetch, HERE / 'kde.json')
    result = materialize(filter_pairs(kde(raw), *reserved()), ROOT / 'open/kde.jsonl')
    print(json.dumps(result, indent=2))
