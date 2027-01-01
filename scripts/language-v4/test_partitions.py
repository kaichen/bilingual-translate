import json
from collections import Counter
from unittest import TestCase, skipUnless

import pyarrow.parquet as pq

from prepare import HISTORY, article_id, exclude, prose
from wiki import HERE, KNOWN, RAW, ROOT, UNKNOWN, V2, digest, key, paragraph


class Partitions(TestCase):
    def test_sampling(self):
        self.assertEqual(article_id('https://example.org/wiki/A_B#C'), article_id('https://example.org/wiki/A%20B'))
        self.assertIsNone(paragraph('x' * 139 + '\n' + 't' * 501))
        a, b = '示' * 140, 'ü' * 500
        self.assertEqual(paragraph(b + '\n' + a), paragraph(a + '\n' + b))
        self.assertIn(paragraph(a + '\n' + b), (a, b))

    @skipUnless((RAW / 'iso.txt').exists(), '需要本地语言项目表')
    def test_unseen_projects_and_prose(self):
        table = pq.ParquetFile(V2 / 'raw/wiki-train.parquet')
        codes = set(json.loads(table.schema_arrow.metadata[b'huggingface'])['info']['features']['label']['names'])
        codes.update(json.loads(s)['lang'].split('_')[0] for s in
                     (V2.parent / 'language-v1/sealed/unseen.jsonl').read_bytes().splitlines())
        iso = {}
        for line in (RAW / 'iso.txt').read_text('utf-8-sig').splitlines():
            first, second, code, *_ = line.split('|')
            if code:
                iso[code] = second or first
        self.assertTrue(set(UNKNOWN).isdisjoint(codes | set(KNOWN)))
        normalized = {iso.get(s, s) for s in UNKNOWN}
        self.assertEqual(len(normalized), 54)
        self.assertTrue(normalized.isdisjoint(codes))
        pages = {'d/prose': set(), 'e/prose': set()}
        for name, _, page, _, _ in prose():
            pages[name].add(page)
        self.assertEqual([len(group) for group in pages.values()], [281, 281])
        self.assertTrue(pages['d/prose'].isdisjoint(pages['e/prose']))

    @skipUnless((ROOT / 'sealed/e/wiki.jsonl').exists(), '需要本地新分区')
    def test_against_history_and_each_other(self):
        texts, groups = exclude(HISTORY)
        for part, spec in json.loads((HERE / 'splits.json').read_bytes()).items():
            wave, suite = part.split('/')
            data = (ROOT / ('open' if wave == 'open' else 'sealed/' + wave) / (suite + '.jsonl')).read_bytes()
            self.assertEqual(digest(data), spec['sha256'])
            rows = [json.loads(line) for line in data.splitlines()]
            current = {key(r['text']) for r in rows}
            ids = {r['group'] for r in rows}
            counts = Counter(r['lang'] for r in rows)
            self.assertEqual(len(rows), len(current))
            self.assertEqual((len(rows), len(ids), len(counts)), (spec['size'], spec['groups'], spec['languages']))
            self.assertTrue(current.isdisjoint(texts) and ids.isdisjoint(groups))
            if suite in ('wiki', 'unknown'):
                self.assertTrue(all(140 <= len(r['text']) <= 500 for r in rows))
                self.assertEqual(len(rows), len(ids))
            if suite == 'unknown':
                self.assertTrue(max(counts.values()) <= 120)
                self.assertEqual(set(counts), set(UNKNOWN['de'.index(wave)::2]))
            texts.update(current)
            groups.update(ids)
        for name in ('known', 'other'):
            path = ROOT / 'open' / (name + '.jsonl')
            if not path.exists():
                continue
            rows = [json.loads(s) for s in path.read_bytes().splitlines()]
            current = {key(r['text']) for r in rows}
            ids = {r['group'] for r in rows}
            self.assertEqual(len(current), len(rows))
            self.assertTrue(current.isdisjoint(texts) and ids.isdisjoint(groups))
            self.assertTrue(set(UNKNOWN).isdisjoint(r['lang'] for r in rows))
            texts.update(current)
            groups.update(ids)
