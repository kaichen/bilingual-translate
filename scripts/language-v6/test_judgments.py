from unittest import TestCase

from judgments import match, resolve
from passages import ordered


class Adjudication(TestCase):
    def test_independent_permutations(self):
        rows = [dict(id=str(i), lang=lang) for i, lang in enumerate(('en', 'fr', 'it', 'ko', 'other', 'es'))]
        for side in 'ab':
            labels = ' '.join(r['lang'] for r in ordered(rows, side))
            self.assertEqual(match(rows, side, labels), {r['id']: r['lang'] for r in rows})
            for corrupt in [labels + ' ru', labels.replace('ko', 'zxx'), labels.lstrip().split(' ', 1)[1]]:
                with self.assertRaises(ValueError):
                    match(rows, side, corrupt)

    def test_two_readers(self):
        self.assertEqual(resolve('out', 'en', 'en'), ('en', 'known'))
        self.assertEqual(resolve('fr', 'other', 'other'), ('und', 'other'))
        self.assertEqual(resolve('out', 'other', 'other'), ('out', 'other'))
        self.assertEqual(resolve('ja', 'other', 'ko'), ('ja', 'disagree'))
        self.assertEqual(resolve('zh-Hans', 'mixed', 'mixed'), ('zh-Hans', 'mixed'))
        self.assertEqual(resolve('fr', 'unclear', 'unclear'), ('fr', 'unclear'))
