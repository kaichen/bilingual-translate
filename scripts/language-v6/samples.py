"""GNOME 与 Global Voices 只读原件。保留平行原句组，按 Global Voices 的文档边界隔离。"""
from collections import defaultdict
import argparse
import io
import json
import subprocess
import xml.etree.ElementTree as ET
import zipfile

from passages import CODES, HERE, RAW, digest, key, path_for, record, reserved, save, unique
from prepare import ui
from media import catalogs


def sources(download):
    RAW.mkdir(parents=True, exist_ok=True)
    files = json.loads((HERE / 'sources.json').read_bytes())
    for name, info in files.items():
        path = RAW / name
        if download and not path.exists():
            data = subprocess.check_output(['curl', '-fsSL', '--proto', '=https', '--max-filesize', '75000000',
                                            '--retry', '3', '--max-time', '210', info['url']])
            if digest(data) != info['sha256']:
                raise ValueError('下载摘要不符 ' + name)
            save(path, data)
        if digest(path.read_bytes()) != info['sha256']:
            raise ValueError('原始归档有变 ' + name)
    return files


def documents(xml):
    # 三份归档在最后一个完整文档后缺少根闭合标签。文档内的损坏仍由 XML 解析器拒绝。
    data = xml.read().rstrip()
    if data.endswith(b'</linkGrp>'):
        data += b'</cesAlign>'
    for _, group in ET.iterparse(io.BytesIO(data)):
        if group.tag != 'linkGrp':
            continue
        a, b = group.attrib['fromDoc'], group.attrib['toDoc']
        doc = a if a.startswith('en/') else b
        if not doc.startswith('en/'):
            raise ValueError('缺少英文对照文档')
        wave = 'hi'[int(digest(doc.encode())[-1], 16) % 2]
        for _ in group.iter('link'):
            yield wave, doc
        yield wave, None
        group.clear()


def parallel(name):
    pair = name.removesuffix('.txt.zip')
    code, = set(pair.split('-')) - {'en'}
    lang = {'jp': 'ja', 'zhs': 'zh-Hans'}.get(code, code)
    base = 'GlobalVoices.' + pair + '.'
    with zipfile.ZipFile(RAW / name) as z, z.open(base + 'xml') as meta, \
            z.open(base + 'en') as en, z.open(base + code) as local:
        for (wave, doc), english, value in zip(documents(meta), en, local, strict=True):
            if doc is None:
                if english.strip() or value.strip():
                    raise ValueError('平行语料的文档边界与 XML 不符 ' + pair)
                continue
            yield wave, doc, english.decode('utf-8').strip(), lang, value.decode('utf-8').strip()


def candidates(files):
    for wave, name in [('h', 'gnome-control-center'), ('i', 'gnome-builder')]:
        yield from ui(wave, catalogs([RAW / (name + '.tar.xz')]))
    for name in files:
        if not name.endswith('.txt.zip'):
            continue
        for wave, _, english, code, value in parallel(name):
            group = 'voices/' + digest(key(english).encode())[:32]
            yield wave + '/prose', 'prose', group, 'en', english
            yield wave + '/prose', 'prose', group, code, value


def prepare(download):
    files = sources(download)
    texts, groups, ids = reserved()
    for part, spec in json.loads((HERE / 'articles.json').read_bytes()).items():
        if part.startswith('masked-'):
            continue
        data = path_for(part).read_bytes()
        if digest(data) != spec['sha256']:
            raise ValueError('新百科分区不符')
        for row in map(json.loads, data.splitlines()):
            ids.add(row['id'])

    def clean():
        for row in candidates(files):
            norm = key(row[-1])
            if digest(norm.encode())[:32] in ids:
                texts.add(norm)
            yield row

    buckets = defaultdict(list)
    for part, _, row in unique(clean(), texts):
        if row['group'] not in groups:
            buckets[part, row['lang']].append(row)
    banks = defaultdict(list)
    for (part, _), batch in sorted(buckets.items()):
        batch.sort(key=lambda r: r['id'])
        banks[part].extend(batch[:1000] if part.endswith('/prose') else batch)
    if banks.keys() != {w + '/' + k for w in 'hi' for k in ('ui', 'prose')}:
        raise ValueError('来源不完整')
    spec = {}
    for part, rows in banks.items():
        expected = set(CODES.values()) - ({'uk'} if part.endswith('/prose') else set())
        if {r['lang'] for r in rows} != expected:
            raise ValueError('语种不全 ' + part)
        spec[part] = record(part, rows)
    save(HERE / 'samples.json', (json.dumps(spec, indent=2) + '\n').encode())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
