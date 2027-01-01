"""补充独立软件的界面数据，保持所有已用分区和训练组相互隔离。"""
import argparse
import gettext
import io
import json
import subprocess
import tarfile

from training import HERE, ROOT, digest, fetch, filter_pairs, key, materialize, reserved

LANGS = {s: s for s in ['fr', 'ru', 'ja', 'ko', 'uk', 'de', 'es', 'it', 'pt']}
LANGS['zh-CN'] = 'zh-Hans'


def libreoffice(path):
    with tarfile.open(path, 'r|xz') as archive:
        for member in archive:
            parts = member.name.split('/')
            if not (len(parts) == 6 and parts[2] == 'source' and parts[3] in LANGS and
                    parts[-1] == 'messages.po' and member.isfile()):
                continue
            source = archive.extractfile(member).read()
            mo = subprocess.check_output(['msgfmt', '-o', '-', '-'], input=source)
            catalog = gettext.GNUTranslations(io.BytesIO(mo))._catalog
            for k, v in catalog.items():
                if k and isinstance(k, str):
                    yield k.split('\x04')[-1].replace('~', ''), LANGS[parts[3]], v.replace('~', '')


def exclude(previous):
    texts, groups = reserved()
    for filename, sha in previous.items():
        data = (ROOT / 'open' / filename).read_bytes()
        if digest(data) != sha:
            raise ValueError('已有训练材料不符 ' + filename)
        for line in data.splitlines():
            row = json.loads(line)
            groups.add(row['group'])
            texts.add(key(row['text']))
    return texts, groups


KDE = {'kde.jsonl': 'e8ce1dfde0b8ef7b330844e7bd814baed0e83fc8adac9cd306eaf6fd0ff1ff02'}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    raw = ROOT / 'raw'
    fetch(raw, parser.parse_args().fetch, HERE / 'locale.json')
    rows = filter_pairs(libreoffice(raw / 'libreoffice.tar.xz'), *exclude(KDE))
    print(json.dumps(materialize(rows, ROOT / 'open/lo.jsonl'), indent=2))
