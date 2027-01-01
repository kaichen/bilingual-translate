import json
from unittest import TestCase, skipUnless

from corpus import HERE, ROOT, digest, key, unique, v1_keys


class PartitionTest(TestCase):
    def test_related_messages_never_cross_waves(self):
        records = [
            ('a', 'ui', 'one', 'fr', 'Fermer'),
            ('a', 'ui', 'one', 'de', 'Schließen'),
            ('b', 'ui', 'two', 'fr', 'ＦＥＲＭＥＲ!'),
            ('b', 'ui', 'two', 'en', 'Close'),
            ('b', 'ui', 'three', 'fr', 'Menu'),
            ('b', 'ui', 'three', 'en', 'Menu'),
            ('b', 'ui', 'four', 'en', 'Older'),
            ('b', 'ui', 'four', 'fr', 'Ancien'),
            ('open', 'ui', 'five', 'en', 'Open this page'),
        ]
        rows = list(unique(records, {key('older')}))
        self.assertEqual([row['group'] for _, _, row in rows], ['five'])

    @skipUnless((ROOT / 'sealed/c/unknown.jsonl').exists(), '运行 corpus.py 后验证全量语料')
    def test_materialized_splits(self):
        seen, groups, languages = v1_keys(ROOT), set(), set()
        for part, entries in json.loads((HERE / 'splits.json').read_bytes()).items():
            directory = ROOT / ('open' if part == 'open' else 'sealed/' + part)
            for name, spec in entries.items():
                data = (directory / f'{name}.jsonl').read_bytes()
                self.assertEqual(digest(data), spec['sha256'])
                rows = [json.loads(line) for line in data.splitlines()]
                self.assertEqual(len(rows), spec['size'])
                keys = {key(row['text']) for row in rows}
                self.assertEqual(len(rows), len(keys))
                self.assertTrue(seen.isdisjoint(keys))
                seen.update(keys)
                here = {row['group'] for row in rows}
                self.assertEqual(len(here), spec['groups'])
                self.assertTrue(groups.isdisjoint(here))
                groups.update(here)
                if name == 'unknown':
                    labels = {row['lang'] for row in rows}
                    self.assertEqual(len(labels), spec['languages'])
                    self.assertTrue(languages.isdisjoint(labels))
                    languages.update(labels)
        train = ROOT / 'open/train.jsonl'
        if train.exists():
            data = train.read_bytes()
            self.assertEqual(digest(data), '32801394cc7e577e712dd4375cdedb49a254396fadc11a0f16a121fa8309affa')
            for line in data.splitlines():
                row = json.loads(line)
                self.assertNotIn(row['group'], groups)
                norm = key(row['text'])
                self.assertNotIn(norm, seen)
                seen.add(norm)
