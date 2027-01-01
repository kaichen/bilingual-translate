"""独立的 Qt 软件文案。只取已翻译的单数纯文本，不执行源码或解包到磁盘。"""
import argparse
import json
import tarfile
from xml.etree import ElementTree

from training import HERE, ROOT, fetch, filter_pairs, key, materialize
from locale_data import exclude
from extended import USED

LOCALES = {s: s for s in ('fr', 'de', 'es', 'ja', 'ko', 'ru', 'uk', 'it', 'pt')}
LOCALES.update(zh_CN='zh-Hans', pt_BR='pt', it_IT='it', uk_UA='uk')


def pairs(raw, names):
    for name in names:
        with tarfile.open(raw / name, 'r|*') as source:
            for item in source:
                if not item.isfile() or '/translations/' not in item.name or not item.name.endswith('.ts'):
                    continue
                doc = ElementTree.fromstring(source.extractfile(item).read())
                lang = LOCALES.get(doc.get('language'))
                if not lang:
                    continue
                for msg in doc.iter('message'):
                    tr = msg.find('translation')
                    if msg.get('numerus') or tr is None or tr.get('type') or not tr.text:
                        continue
                    original = msg.findtext('source')
                    if original and not any(s in original + tr.text for s in ('<', '>', '%')):
                        yield original, lang, tr.text


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true')
    raw = ROOT / 'raw'
    fetch(raw, parser.parse_args().fetch, HERE / 'qt.json')
    texts, groups = exclude({**USED, 'extended.jsonl': '7ee3e0f3c4198a846fdf81e5793978dac13b637a2546071fac3a5e4c01c34b57'})
    for label, names in [('players', ['smplayer.tar.xz', 'qmmp.tar.bz2']), ('cut', ['shotcut.tar.xz'])]:
        rows = list(filter_pairs(pairs(raw, names), texts, groups))
        print(label, json.dumps(materialize(rows, ROOT / f'open/{label}.jsonl')))
        groups.update(row['group'] for row in rows)
        texts.update(key(row['text']) for row in rows)
