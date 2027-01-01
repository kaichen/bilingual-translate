"""v2 独立语料。先按来源与原文组切分，再排除跨分区、跨语言和 v1 重叠。"""
import argparse
from collections import defaultdict
import gettext
from hashlib import sha256
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import unicodedata
import zipfile

import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2] / '.agents/out/language-v2'
CODES = dict(zip('eng fra jpn kor rus zho deu spa ita por ukr'.split(),
                 'en fr ja ko ru zh-Hans de es it pt uk'.split(), strict=True))
LANGS = {k: k for k in ('ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'uk')}
LANGS.update(zh_CN='zh-Hans', pt_BR='pt')
WAVES = ('a', 'b', 'c')


def digest(data):
    return sha256(data).hexdigest()


def key(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', text).casefold())


def fetch(raw, download, manifest='sources.json'):
    raw.mkdir(parents=True, exist_ok=True)
    for name, spec in json.loads((HERE / manifest).read_bytes()).items():
        path = raw / name
        if not path.exists() and download:
            data = subprocess.check_output(['curl', '-fsSL', '--proto', '=https', '--retry', '2',
                                            '--connect-timeout', '20', '--max-time', '300', spec['url']])
            if digest(data) != spec['sha256']:
                raise ValueError('下载摘要不符 ' + name)
            path.write_bytes(data)
        if not path.exists() or digest(path.read_bytes()) != spec['sha256']:
            raise ValueError('原文件缺失或不符 ' + name)


def v1_keys(root):
    v1 = root.parent / 'language-v1'
    reserved = {key(t) for pair in json.loads((HERE.parent / 'phrases.json').read_bytes()) for t in pair}
    specs = json.loads((HERE.parent / 'splits.json').read_bytes())
    specs['unseen'] = {'sha256': '31447f9f0b3d8a416d20d0bde7442b0d1e96fc6da70db511abe8872d77c05f64'}
    for name, spec in specs.items():
        data = (v1 / ('open' if name in ('train', 'dev') else 'sealed') / f'{name}.jsonl').read_bytes()
        if digest(data) != spec['sha256']:
            raise ValueError('v1 语料不符 ' + name)
        reserved.update(key(json.loads(line)['text']) for line in data.splitlines())
    return reserved


def wave(group):
    return WAVES[int(digest(group.encode())[:8], 16) % len(WAVES)]


def messages(raw, files=('gtk.tar.xz', 'vlc.tar.xz')):
    # GNU msgfmt 去除模糊、作废、未翻译的消息。原文及所有译文跟随同一消息组。
    for source in files:
        with tarfile.open(raw / source, 'r|*') as archive:
            for member in archive:
                parts = member.name.split('/')
                if len(parts) != 3 or parts[1] != 'po' or not parts[2].endswith('.po'):
                    continue
                lang = LANGS.get(Path(parts[2]).stem)
                if not lang or not member.isfile():
                    continue
                catalog = subprocess.check_output(['msgfmt', '-o', '-', '-'], input=archive.extractfile(member).read())
                for original, value in gettext.GNUTranslations(io.BytesIO(catalog))._catalog.items():
                    if not original or not isinstance(original, str):
                        continue
                    english = original.split('\x04')[-1]
                    if re.search(r'[%$<>{}|\n]', english + value):
                        continue
                    group = 'ui/' + digest(key(english).encode())[:32]
                    part = wave(group) if source == 'vlc.tar.xz' else 'open'
                    for label, text in [('en', english), (lang, value)]:
                        yield part, 'ui', group, label, text.replace('_', '').replace('&', '')


def prose(raw):
    with zipfile.ZipFile(raw / 'xnli.zip') as archive:
        for split in ('dev', 'test'):
            for line in archive.open('XNLI-1.0/xnli.' + split + '.jsonl'):
                row = json.loads(line)
                lang = 'zh-Hans' if row['language'] == 'zh' else row['language']
                if lang not in CODES.values():
                    continue
                group = 'xnli/' + row['promptID']
                part = 'open' if split == 'dev' else wave(group)
                for text in (row['sentence1'], row['sentence2']):
                    yield part, 'prose', group, lang, text


def wiki(raw):
    for split in ('train', 'test'):
        table = pq.ParquetFile(raw / f'wiki-{split}.parquet')
        labels = json.loads(table.schema_arrow.metadata[b'huggingface'])['info']['features']['label']['names']
        for batch in table.iter_batches(batch_size=4096):
            for r in batch.to_pylist():
                code = labels[r['label']]
                text = r['sentence']
                group = 'wiki/' + digest(key(text).encode())[:32]
                if code in CODES:
                    part = 'open' if split == 'train' else wave(group)
                    yield part, 'wiki', group, CODES[code], text
                else:
                    # 陌生语种整种留出。一种语言只会进入一个分区。
                    part = ('open', *WAVES)[int(digest(code.encode())[:8], 16) % 4]
                    if (part == 'open') == (split == 'train'):
                        yield part, 'unknown', group, code, text


def unique(records, reserved):
    owners, by_text, blocked, ambiguous = {}, {}, set(), set()
    for part, suite, group, lang, text in records:
        text = text.strip()
        if not 3 <= len(text) <= 500 or not any(c.isalpha() for c in text) or '://' in text:
            continue
        norm = key(text)
        if norm in reserved or owners.setdefault(group, part) != part:
            blocked.add(group)
        if norm in by_text:
            first = by_text[norm]
            if first[0] != part:
                blocked.update((first[2], group))
            if first[3] != lang:
                ambiguous.add(norm)
        else:
            by_text[norm] = (part, suite, group, lang, text)
    for norm, (part, suite, group, lang, text) in by_text.items():
        if group not in blocked and norm not in ambiguous:
            yield part, suite, dict(id=digest(norm.encode())[:32], group=group, lang=lang, text=text)


def prepare(root, download):
    raw = root / 'raw'
    fetch(raw, download)
    groups = defaultdict(list)
    records = (row for source in (messages, prose, wiki) for row in source(raw))
    for part, suite, row in unique(records, v1_keys(root)):
        groups[part, suite, row['lang']].append(row)
    banks = defaultdict(list)
    for (part, suite, _), rows in sorted(groups.items()):
        # 控制长尾语言占比，保留每种语言按摘要排序的前 120 条。
        rows.sort(key=lambda r: r['id'])
        banks[part, suite].extend(rows[:120] if suite == 'unknown' else rows)
    manifest = {}
    frozen = HERE / 'splits.json'
    specs = json.loads(frozen.read_bytes()) if frozen.exists() else {}
    for part in ('open', *WAVES):
        directory = root / ('open' if part == 'open' else 'sealed/' + part)
        directory.mkdir(parents=True, exist_ok=True)
        manifest[part] = {}
        for suite in ('ui', 'prose', 'wiki', 'unknown'):
            rows = banks[part, suite]
            if not rows:
                raise ValueError(f'空语料 {part}/{suite}')
            data = ''.join(json.dumps(r, separators=(',', ':'), ensure_ascii=False) + '\n' for r in rows).encode()
            item = dict(size=len(rows), groups=len({r['group'] for r in rows}),
                        languages=len({r['lang'] for r in rows}), sha256=digest(data))
            manifest[part][suite] = item
            if specs and specs[part][suite] != item:
                raise ValueError(f'语料不符 {part}/{suite}')
            (directory / (suite + '.jsonl')).write_bytes(data)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(ROOT, parser.parse_args().fetch)
