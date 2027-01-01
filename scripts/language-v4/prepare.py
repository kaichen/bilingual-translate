"""仅生成开发与封存语料。只打印字节摘要和计数；不加载模型。"""
from collections import defaultdict
from pathlib import Path
import argparse
import json
import re
import subprocess
import tarfile
from urllib.parse import unquote, urlsplit

from wiki import HERE, KNOWN, RAW, ROOT, SOURCES, UNKNOWN, V2, articles, digest, key
from corpus import unique
from extended import USED
from locale_data import exclude
from media import catalogs

HISTORY = {
    **USED,
    'extended.jsonl': '7ee3e0f3c4198a846fdf81e5793978dac13b637a2546071fac3a5e4c01c34b57',
    'players.jsonl': '90a5a9dc8f40011fb9da225f12fe632cea64c60048f0fcf0495e814e00968b10',
    'cut.jsonl': 'e2b748a4663b6bfcb52c823308139eb427f139e9d45d83e91336c81f2b954a48',
}
LOCALES = dict(zip('en-US de-DE fr-FR es-ES it-IT pt-BR ru-RU uk-UA ja-JP ko-KR zh-CN'.split(), KNOWN, strict=True))
FLORES = dict(zip(('eng_Latn deu_Latn fra_Latn spa_Latn ita_Latn por_Latn rus_Cyrl '
                   'ukr_Cyrl jpn_Jpan kor_Hang zho_Hans').split(), KNOWN, strict=True))


def files(download):
    RAW.mkdir(parents=True, exist_ok=True)
    for name, info in SOURCES['files'].items():
        path = RAW / name
        if download and not path.exists():
            data = subprocess.check_output(['curl', '-fsSL', '--proto', '=https', '--retry', '2',
                                            '--max-time', '240', info['url']])
            if digest(data) != info['sha256']:
                raise ValueError('下载摘要不符 ' + name)
            path.write_bytes(data)
        if digest(path.read_bytes()) != info['sha256']:
            raise ValueError('本地文件变化 ' + name)


def obs():
    locales = defaultdict(dict)
    with tarfile.open(RAW / 'obs.tar.xz', 'r|xz') as archive:
        for member in archive:
            p = Path(member.name)
            if not member.isfile() or p.parent.name != 'locale' or p.suffix != '.ini' or p.stem not in LOCALES:
                continue
            strings = {}
            for line in archive.extractfile(member).read().decode('utf-8-sig').splitlines():
                name, _, raw = line.partition('=')
                if not raw.startswith('"') or not raw.endswith('"'):
                    continue
                try:
                    strings[name] = json.loads(raw)
                except json.JSONDecodeError:
                    continue
            locales[p.parent][LOCALES[p.stem]] = strings
    for part in locales.values():
        for name, english in part['en'].items():
            for code, local in part.items():
                if code != 'en' and name in local:
                    yield english, 'zh-Hans' if code == 'zh' else code, local[name]


def ui(wave, pairs):
    for original, code, value in pairs:
        if re.search(r'[%$<>{}|\n]', original + value):
            continue
        group = 'ui/' + digest(key(original).encode())[:32]
        for lang, text in (('en', original), (code, value)):
            yield wave + '/ui', 'ui', group, lang, text.replace('_', '').replace('&', '')


def article_id(url):
    # 同篇文章的锚点、不同转义写法共用同一组。
    loc = urlsplit(url)
    name = loc.netloc.lower() + unquote(loc.path).replace('_', ' ')
    return 'article/' + digest(name.encode())[:32]


def prose():
    versions = {'dev': 'd', 'devtest': 'e'}
    tables = {}
    with tarfile.open(RAW / 'flores.tar.gz', 'r|gz') as archive:
        for m in archive:
            name = Path(m.name)
            if m.isfile() and (name.name.startswith('metadata_') or
                               (name.stem in FLORES and name.parent.name in versions)):
                tables[name.name] = archive.extractfile(m).read().decode().splitlines()
    for split, wave in versions.items():
        urls = [line.split('\t')[0] for line in tables['metadata_' + split + '.tsv'][1:]]
        for file, lang in FLORES.items():
            for url, text in zip(urls, tables[file + '.' + split], strict=True):
                yield wave + '/prose', 'prose', article_id(url), 'zh-Hans' if lang == 'zh' else lang, text


def records():
    yield from ui('open', catalogs([RAW / 'darktable.tar.xz']))
    yield from ui('d', obs())
    yield from ui('e', catalogs([RAW / 'inkscape.tar.xz']))
    yield from prose()
    for code in KNOWN + UNKNOWN:
        for wave, suite, url, lang, text in articles(code, False):
            yield wave + '/' + suite, suite, article_id(url), lang, text


def prepare():
    texts, groups = exclude(HISTORY)
    buckets = defaultdict(list)
    for part, suite, row in unique(records(), texts):
        if row['group'] not in groups:
            buckets[part, row['lang']].append(row)
    banks = defaultdict(list)
    for (part, _), rows in sorted(buckets.items()):
        rows.sort(key=lambda r: r['id'])
        banks[part].extend(rows[:120] if part.endswith('/unknown') else rows)
    expected = {'open/ui', *(wave + '/' + k for wave in 'de' for k in ('ui', 'prose', 'wiki', 'unknown'))}
    if banks.keys() != expected:
        raise ValueError('缺少来源分区')
    manifest = {}
    frozen = HERE / 'splits.json'
    saved = json.loads(frozen.read_bytes()) if frozen.exists() else None
    for part, rows in banks.items():
        wave, suite = part.split('/')
        data = ''.join(json.dumps(r, separators=(',', ':'), ensure_ascii=False) + '\n' for r in rows).encode()
        langs = {r['lang'] for r in rows}
        if wave != 'open' and suite != 'unknown' and len(langs) != 11:
            raise ValueError('已知语种数异常 ' + part)
        spec = dict(size=len(rows), groups=len({r['group'] for r in rows}), languages=len(langs), sha256=digest(data))
        manifest[part] = spec
        if saved and spec != saved[part]:
            raise ValueError('分区与冻结摘要不符 ' + part)
        path = ROOT / ('open' if wave == 'open' else 'sealed/' + wave) / (suite + '.jsonl')
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.read_bytes() != data:
            raise ValueError('拒绝覆盖已有分区 ' + part)
        if not path.exists():
            path.write_bytes(data)
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    files(parser.parse_args().fetch)
    print(json.dumps(prepare(), indent=2))
