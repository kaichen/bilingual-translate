from collections import Counter
import json
from unittest import TestCase, skipUnless

from dataset import CODES, HERE, ROOT, context, digest, history, key, partitions, path_for
from documents import RAW, aligned, files, pud
from open_context import exclusions, sources


class Inputs(TestCase):
    @skipUnless((ROOT / 'open/unknown.json').exists(), '需要按文档生成开放上下文')
    def test_development_alignment(self):
        texts, ids = exclusions()
        manifest = json.loads((HERE / 'open.json').read_bytes())
        for name, rows in sources():
            data = (ROOT / 'open' / (name + '.json')).read_bytes()
            self.assertEqual(digest(data), manifest[name]['sha256'])
            neighbors = json.loads(data)
            self.assertTrue(set(neighbors) == {r['id'] for r in rows.values()})
            self.assertTrue(all(len(items) <= 2 for items in neighbors.values()))
            local = {key(t) for items in neighbors.values() for t in items}
            self.assertTrue(texts.isdisjoint(local))
            hashes = {digest(t.encode())[:32] for t in local}
            self.assertTrue(ids.isdisjoint(hashes))
            ids.update(hashes)

    def test_windows(self):
        first, left, target, right = [s * 25 for s in ('First ', 'Left ', 'Current ', 'Right ')]
        page = '\n'.join(['short', first, left, target, 'https://bad.test/' + first, right])
        self.assertEqual(context(page, target.strip()), [first.strip(), left.strip()])
        page = '\n'.join([target.lower(), target, first * 2, first * 2])
        self.assertEqual(context(page, target.strip()), [(first * 2)[:224]])
        self.assertEqual(context(target, target.strip()), [])

    def test_misaligned(self):
        with self.assertRaises(ValueError):
            list(aligned(['# sent_id = n12312312', '# sent_id = n12312313', '# text = words']))
        with self.assertRaises(ValueError):
            list(aligned(['# text = no identifier']))

    @skipUnless((RAW / 'en.conllu').exists(), '需要 PUD 原件')
    def test_translations_stay_together(self):
        counts, owners = Counter(), {}
        for part, _, group, _, _ in pud(files(False)):
            self.assertEqual(owners.setdefault(group, part), part)
            counts[part] += 1
        self.assertEqual(counts, {'j/prose': 5030, 'k/prose': 4970})
        self.assertEqual(len(owners), 397)

    @skipUnless((ROOT / 'sealed/k/wiki.jsonl').exists(), '需要按文档准备独立语料')
    def test_history_and_context(self):
        texts, groups, ids = history()
        specs = json.loads((HERE / 'splits.json').read_bytes())
        self.assertEqual(len(specs), 8)
        extra, unseen = set(), set()
        pool = list(partitions(False))
        for part, spec in specs.items():
            wave, suite = part.split('/')
            raw = path_for(part).read_bytes()
            self.assertEqual(digest(raw), spec['sha256'])
            rows = list(map(json.loads, raw.splitlines()))
            docs = {r['group'] for r in rows}
            normalized = {key(r['text']) for r in rows}
            labels = Counter(r['lang'] for r in rows)
            self.assertEqual((len(rows), len(docs), len(labels)), (spec['size'], spec['groups'], spec['languages']))
            self.assertTrue(normalized.isdisjoint(texts) and docs.isdisjoint(groups))
            hashes = {digest(t.encode())[:32] for t in normalized}
            self.assertEqual(len(hashes), len(rows))
            self.assertTrue(hashes.isdisjoint(ids | extra) and hashes == {r['id'] for r in rows})
            ids.update(hashes)
            groups.update(docs)
            if suite in ('wiki', 'unknown'):
                self.assertEqual(len(docs), len(rows))
                local = [s for r in rows for s in r['neighbors']]
                self.assertTrue(all(len(row['neighbors']) <= 2 for row in rows))
                self.assertTrue(all(len(s) <= 224 and '://' not in s and key(s) not in texts for s in local))
                unique = {digest(key(s).encode())[:32] for s in local}
                self.assertTrue(unique.isdisjoint(ids | extra))
                extra.update(unique)
                self.assertEqual(spec['neighbors'], [sum(len(r['neighbors']) == i for r in rows) for i in range(3)])
            else:
                self.assertFalse(any('neighbors' in r for r in rows))
            if suite == 'unknown':
                held = {label for _, label, _, old in pool if old == {'j': 'f', 'k': 'g'}[wave]}
                self.assertTrue(set(labels) <= held and held.isdisjoint(unseen))
                self.assertLessEqual(max(labels.values()), 120)
                unseen.update(held)
            else:
                self.assertEqual(set(labels), set(CODES.values()) - ({'uk'} if suite == 'prose' else set()))
