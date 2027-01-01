import json
from collections import Counter
from unittest import TestCase, skipUnless

from articles import HERE, ROOT, UNKNOWN, partitions
from corpora import CODES, digest, history, key, news, path_for


@skipUnless((ROOT / 'sealed/g/wiki.jsonl').exists(), '需要按文档准备隔离语料')
class CrossSource(TestCase):
    def test_parallel_news(self):
        owners = {}
        for part, _, group, _, _ in news():
            self.assertEqual(owners.setdefault(group, part), part)
        self.assertEqual(Counter(owners.values()), {'f/prose': 63, 'g/prose': 60})

    def test_groups_and_labels(self):
        texts, groups, ids = history()
        projects = list(partitions(False))
        known = set(CODES.values())
        old = set(UNKNOWN)
        seen = set()
        manifest = json.loads((HERE / 'splits.json').read_bytes())
        self.assertEqual(len(manifest), 10)
        for part, spec in manifest.items():
            wave, suite = part.split('/')
            data = path_for(part).read_bytes()
            self.assertEqual(digest(data), spec['sha256'])
            rows = [json.loads(line) for line in data.splitlines()]
            counts = Counter(r['lang'] for r in rows)
            normalized = {key(r['text']) for r in rows}
            article_ids = {r['group'] for r in rows}
            doc_ids = {digest(n.encode())[:32] for n in normalized}
            self.assertEqual((len(rows), len(article_ids), len(counts)), (spec['size'], spec['groups'], spec['languages']))
            self.assertEqual(len(normalized), len(rows))
            self.assertTrue(doc_ids == {r['id'] for r in rows} and doc_ids.isdisjoint(ids))
            self.assertTrue(normalized.isdisjoint(texts) and article_ids.isdisjoint(groups), part)
            if suite in ('wiki', 'unknown'):
                self.assertEqual(len(article_ids), len(rows))
                self.assertTrue(all(140 <= len(r['text']) <= 500 for r in rows))
            if suite != 'unknown':
                self.assertEqual(set(counts), known)
            else:
                pool = {label for _, label, _, use in projects if (use or 'open') == wave} - known
                self.assertTrue(set(counts) <= pool and pool.isdisjoint(seen) and pool.isdisjoint(old))
                seen.update(pool)
                if wave != 'open':
                    self.assertEqual(len(pool), 81)
                    self.assertLessEqual(max(counts.values()), 120)
            texts.update(normalized)
            groups.update(article_ids)
            ids.update(doc_ids)
