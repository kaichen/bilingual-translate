"""仅解码固定版本 wordfreq 的聚合统计，不执行下载包中的代码。"""
import argparse
from gzip import decompress
from hashlib import sha256
from pathlib import Path
import subprocess
from zipfile import ZipFile

try:
    import msgpack
except ImportError:
    from pip._vendor import msgpack

ROOT = Path(__file__).resolve().parents[2] / '.agents/out/language-v3'
URL = 'https://files.pythonhosted.org/packages/24/61/62835c475d69872d30689f284497853fe33fe1d6dd18f57346d13305861d/wordfreq-3.1.1-py3-none-any.whl'
SHA = '4b1c6ecffc6198be3396d5cf871c4423ca71c907c231348d352dd54d62b97473'


def prepare(download):
    path = ROOT / 'raw/wordfreq.whl'
    if not path.exists() and download:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = subprocess.check_output(['curl', '--proto', '=https', '-fsSL', '--retry', '2', URL])
        if sha256(data).hexdigest() != SHA:
            raise ValueError('下载摘要不符')
        path.write_bytes(data)
    if sha256(path.read_bytes()).hexdigest() != SHA:
        raise ValueError('词频表来源不符')
    folder = ROOT / 'open'
    folder.mkdir(exist_ok=True)
    with ZipFile(path) as archive:
        for lang in 'en fr de es it pt ru uk ja zh'.split():
            data = decompress(archive.read(f'wordfreq/data/large_{lang}.msgpack.gz'))
            info, *buckets = msgpack.unpackb(data, raw=False)
            if info != dict(format='cB', version=1):
                raise ValueError('词频表格式不符')
            target = folder / f'freq-{lang}.tsv'
            with target.open('w', encoding='utf-8', newline='\n') as out:
                for cb, words in enumerate(buckets):
                    for word in words:
                        if word.isalpha():
                            print(word, cb, sep='\t', file=out)
            print(lang, sha256(target.read_bytes()).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    prepare(parser.parse_args().fetch)
