"""冻结基础分类器之后，单独提取三款软件的本地化目录训练校准器。"""
import argparse
import gettext
import io
import json
import tarfile

from locale_data import HERE, ROOT, KDE, exclude, fetch, filter_pairs, materialize
from corpus import LANGS

PREVIOUS = {
    **KDE,
    'lo.jsonl': 'd9f9895563095a2873269aa3034070d801657c2691df7839e88e6ef6f700c725',
    'editor.jsonl': 'b1c9763c7370727eee5f8160c0dcdae5009f77bc7ad70569f1509392de35b3e6',
    'media.jsonl': 'ccfe611054c8d7b3fbf876d8597dc2f741fc42e81c8f11cca73615c8c21a15aa',
}


def payload(path):
    # 只在内存中读 Debian ar 数据段，不安装包或执行包内代码。
    with path.open('rb') as stream:
        if stream.read(8) != b'!<arch>\n':
            raise ValueError('不是 ar 归档')
        while header := stream.read(60):
            size = int(header[48:58])
            if header[:16].strip(b' /') == b'data.tar.xz':
                return io.BytesIO(stream.read(size))
            stream.seek(size + size % 2, 1)
    raise ValueError('缺少 data.tar.xz')


def translations(raw):
    locales = {**LANGS, 'zh_HANS': 'zh-Hans', 'zh': 'zh-Hans'}
    for file in json.loads((HERE / 'calibration.json').read_bytes()):
        with tarfile.open(fileobj=payload(raw / file), mode='r|xz') as archive:
            for member in archive:
                if not member.isfile() or not member.name.endswith('.mo'):
                    continue
                code, folder, _ = member.name.split('/')[-3:]
                if folder != 'LC_MESSAGES' or code not in locales:
                    continue
                catalog = gettext.GNUTranslations(archive.extractfile(member))
                for original, translated in catalog._catalog.items():
                    if original and isinstance(original, str):
                        yield original.split('\x04')[-1].replace('_', ''), locales[code], translated.replace('_', '')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    raw = ROOT / 'raw'
    fetch(raw, parser.parse_args().fetch, HERE / 'calibration.json')
    rows = filter_pairs(translations(raw), *exclude(PREVIOUS))
    print(json.dumps(materialize(rows, ROOT / 'open/calibration.jsonl'), indent=2))
