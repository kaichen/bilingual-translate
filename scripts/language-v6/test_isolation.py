import json
from collections import Counter
from io import BytesIO
from unittest import TestCase, skipUnless
from xml.etree.ElementTree import ParseError

from passages import CODES, HERE, ROOT, digest, key, masked, ordered, partitions, path_for, reserved
from samples import documents


class Anonymity(TestCase):
    def test_document_boundaries(self):
        head = b'<cesAlign><linkGrp fromDoc="de/x" toDoc="en/a"><link/><link/></linkGrp>'
        xml = head + b'<linkGrp fromDoc="en/a" toDoc="es/y"><link/></linkGrp>'
        wave = 'hi'[int(digest(b'en/a')[-1], 16) % 2]
        for end in [b'', b'</cesAlign>']:
            self.assertEqual(list(documents(BytesIO(xml + end))),
                             [(wave, doc) for doc in ('en/a', 'en/a', None, 'en/a', None)])
        with self.assertRaises(ParseError):
            list(documents(BytesIO(xml[:-4])))

    def test_unmarked(self):
        rows = [dict(id=str(i), group='group', text='body ' + str(i), lang='tag') for i in range(12)]
        a, b = [masked(rows, side).decode().splitlines() for side in 'ab']
        self.assertNotEqual(a, b)
        for side, lines in zip('ab', [a, b]):
            self.assertEqual(lines, [f"{n}\t{row['text']}" for n, row in enumerate(ordered(rows, side), 1)])
        with self.assertRaises(ValueError):
            masked([dict(rows[0], text='first\nextra')], 'a')


@skipUnless((ROOT / 'masked/b.txt').exists(), '需要按文档准备隔离语料')
class Isolation(TestCase):
    def test_texts_and_groups(self):
        texts, groups, ids = reserved()
        known = set(CODES.values())
        projects = list(partitions(False))
        unseen = set()
        spec = json.loads((HERE / 'articles.json').read_bytes())
        if (HERE / 'samples.json').exists():
            spec.update(json.loads((HERE / 'samples.json').read_bytes()))
        listing = []
        for part, info in spec.items():
            if part.startswith('masked-'):
                continue
            wave, suite = part.split('/')
            data = path_for(part).read_bytes()
            self.assertEqual(digest(data), info['sha256'])
            rows = list(map(json.loads, data.splitlines()))
            counts = Counter(row['lang'] for row in rows)
            article_ids = {r['group'] for r in rows}
            normalized = {key(r['text']) for r in rows}
            doc_ids = {digest(n.encode())[:32] for n in normalized}
            self.assertEqual((len(rows), len(article_ids), len(counts)),
                             (info['size'], info['groups'], info['languages']))
            self.assertEqual(len(normalized), len(rows))
            self.assertTrue(doc_ids == {r['id'] for r in rows} and doc_ids.isdisjoint(ids))
            self.assertTrue(normalized.isdisjoint(texts) and article_ids.isdisjoint(groups), part)
            if suite in ('wiki', 'unknown'):
                self.assertEqual(len(article_ids), len(rows))
                self.assertTrue(all(140 <= len(r['text']) <= 500 for r in rows))
                self.assertLessEqual(max(counts.values()), 32 if suite == 'unknown' else 240)
                listing.extend(rows)
            if suite != 'unknown':
                self.assertEqual(set(counts), known - ({'uk'} if suite == 'prose' else set()))
            else:
                pool = {lang for _, lang, _, role in projects if role == {'h': 'f', 'i': 'g'}[wave]}
                self.assertEqual(len(pool), 81)
                self.assertTrue(set(counts) <= pool and pool.isdisjoint(unseen | known))
                unseen.update(pool)
            texts.update(normalized)
            ids.update(doc_ids)
            groups.update(article_ids)
        for side in 'ab':
            data = (ROOT / 'masked' / (side + '.txt')).read_bytes()
            self.assertEqual(spec['masked-' + side], dict(sha256=digest(data), size=len(listing)))
            self.assertTrue(data == masked(listing, side))
