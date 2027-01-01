"""用独立播放器与音频软件做训练，用视频编辑器做跨软件验证。"""
import argparse
import gettext
import io
import json
from pathlib import Path
import subprocess
import tarfile

from locale_data import HERE, ROOT, KDE, exclude, fetch, filter_pairs, key, materialize
from corpus import LANGS


def catalogs(paths):
    for path in paths:
        with tarfile.open(path, 'r|xz') as archive:
            for member in archive:
                parts = member.name.split('/')
                if not (len(parts) in (3, 4) and parts[1] == 'po' and member.isfile() and
                        parts[-1].endswith('.po')):
                    continue
                lang = LANGS.get(Path(parts[2]).stem)
                if not lang:
                    continue
                source = archive.extractfile(member).read()
                mo = subprocess.check_output(['msgfmt', '-o', '-', '-'], input=source)
                catalog = gettext.GNUTranslations(io.BytesIO(mo))._catalog
                for k, v in catalog.items():
                    if k and isinstance(k, str):
                        yield k.split('\x04')[-1].replace('_', ''), lang, v.replace('_', '')


def prepare(download):
    raw = ROOT / 'raw'
    fetch(raw, download, HERE / 'media.json')
    texts, groups = exclude({**KDE, 'lo.jsonl': 'd9f9895563095a2873269aa3034070d801657c2691df7839e88e6ef6f700c725'})
    sources = [raw / name for name in json.loads((HERE / 'media.json').read_bytes())]
    editor = raw / 'kdenlive.tar.xz'
    sources.remove(editor)
    # 先保留整个验证来源，再排除训练数据里重复的原句组。
    checked = list(filter_pairs(catalogs([editor]), texts, groups))
    print('editor', materialize(checked, ROOT / 'open/editor.jsonl'))
    texts.update(key(row['text']) for row in checked)
    groups.update(row['group'] for row in checked)
    print('media', materialize(filter_pairs(catalogs(sources), texts, groups), ROOT / 'open/media.jsonl'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
