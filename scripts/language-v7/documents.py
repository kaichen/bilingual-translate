"""仅取公开界面、平行正文原件，锁定摘要和相同的句组。"""
from pathlib import Path
import json
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'language-v6'))
from passages import ROOT as PRIOR, digest, save
from prepare import ui
from media import catalogs

ROOT = PRIOR.parent / 'language-v7'
RAW = ROOT / 'raw'


def files(download):
    spec = json.loads((HERE / 'sources.json').read_bytes())
    for name, item in spec.items():
        path = RAW / name
        if not path.exists() and download:
            url = item['url']
            command = (['gh', 'api', '-H', 'Accept: application/vnd.github.raw+json', url]
                       if url.startswith('repos/') else ['curl', '-fsSL', '--proto', '=https', '--retry', '3',
                                                        '--max-filesize', '12000000', '--max-time', '180', url])
            data = subprocess.check_output(command)
            if digest(data) != item['sha256']:
                raise ValueError('下载摘要不符 ' + name)
            save(path, data)
        if digest(path.read_bytes()) != item['sha256']:
            raise ValueError('原件不符 ' + name)
    return spec


def aligned(lines):
    item = None
    for line in lines:
        if line.startswith('# sent_id = '):
            if item:
                raise ValueError('上一个编号未匹配正文')
            item = line.split(' = ', 1)[1]
            if not re.fullmatch('[nw][0-9]{8}', item):
                raise ValueError('编号结构变化')
        if line.startswith('# text = '):
            if not item:
                raise ValueError('正文缺少编号')
            yield item, line.split(' = ', 1)[1]
            item = None
    if item:
        raise ValueError('末行编号没有正文')


def pud(spec):
    languages = {}
    for name in spec:
        if name.endswith('.conllu'):
            code = Path(name).stem
            rows = list(aligned((RAW / name).read_text().splitlines()))
            if len(rows) != 1000 or len(dict(rows)) != 1000:
                raise ValueError('平行句数量不符 ' + code)
            languages['zh-Hans' if code == 'zh' else code] = dict(rows)
    ids = languages['en'].keys()
    if len(languages) != 10 or not all(s.keys() == ids for s in languages.values()):
        raise ValueError('平行编号未对齐')
    for name in ids:
        prefix = name[:6]
        wave = 'jk'[int(digest(prefix.encode())[-1], 16) % 2]
        for code, table in languages.items():
            yield wave + '/prose', 'prose', 'pud/' + prefix, code, table[name]


def interfaces(spec):
    for wave, package in [('j', 'nautilus'), ('k', 'gnome-software')]:
        name = package + '.tar.xz'
        if name not in spec:
            raise ValueError('缺少归档 ' + name)
        yield from ui(wave, catalogs([RAW / name]))
