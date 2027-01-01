import json
from unittest import TestCase, skipUnless

from training import ROOT, digest, filter_pairs, key, reserved


class TrainingData(TestCase):
    def test_exclude_all_translations_in_both_directions(self):
        pairs = [
            ('Hold', 'it', 'Mantieni'),
            ('Hold', 'fr', 'Conserver'),
            ('Retry', 'es', 'Reintentar'),
            ('New entry', 'de', 'Eintrag'),
            ('Create one', 'es', 'eintrag'),
            ('Lock', 'fr', 'Verrouiller'),
        ]
        observed = {row['text'] for row in filter_pairs(pairs, {'conserver', 'retry'}, set())}
        self.assertEqual(observed, {'New entry', 'Create one', 'Lock', 'Verrouiller'})

    @skipUnless((ROOT / 'open/kde.jsonl').exists(), '需先准备 KDE4 语料')
    def test_actual_groups_and_texts(self):
        texts, groups = reserved()
        data = (ROOT / 'open/kde.jsonl').read_bytes()
        self.assertEqual(digest(data), 'e8ce1dfde0b8ef7b330844e7bd814baed0e83fc8adac9cd306eaf6fd0ff1ff02')
        current = set()
        for line in data.splitlines():
            row = json.loads(line)
            norm = key(row['text'])
            self.assertNotIn(norm, texts)
            texts.add(norm)
            current.add(row['group'])
        self.assertTrue(current.isdisjoint(groups))
        self.assertEqual(len(current), 138023)
        for file, sha in [
            ('lo', 'd9f9895563095a2873269aa3034070d801657c2691df7839e88e6ef6f700c725'),
            ('editor', 'b1c9763c7370727eee5f8160c0dcdae5009f77bc7ad70569f1509392de35b3e6'),
            ('media', 'ccfe611054c8d7b3fbf876d8597dc2f741fc42e81c8f11cca73615c8c21a15aa'),
            ('calibration', '18fe8bf3413c7d84248fac17d3c655364a23fba0f9d5c7f08bce923e8f97c495'),
            ('extended', '7ee3e0f3c4198a846fdf81e5793978dac13b637a2546071fac3a5e4c01c34b57'),
            ('players', '90a5a9dc8f40011fb9da225f12fe632cea64c60048f0fcf0495e814e00968b10'),
            ('cut', 'e2b748a4663b6bfcb52c823308139eb427f139e9d45d83e91336c81f2b954a48'),
        ]:
            check = ROOT / 'open' / (file + '.jsonl')
            if not check.exists():
                continue
            self.assertEqual(digest(check.read_bytes()), sha)
            groups.update(current)
            current = set()
            for line in check.read_bytes().splitlines():
                row = json.loads(line)
                norm = key(row['text'])
                self.assertNotIn(norm, texts)
                self.assertNotIn(row['group'], groups)
                texts.add(norm)
                current.add(row['group'])
