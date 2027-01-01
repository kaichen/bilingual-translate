import json
from unittest import TestCase, skipUnless

from corpus import ROOT, collect_external, components, digest, key


class CorpusTest(TestCase):
    def test_translation_chain_and_reserved_text(self):
        pairs = [
            ("1", "fr", "Close now!", "Fermer"),
            ("2", "fr", "Shut it", "FERMER."),
            ("3", "ja", "Ｓｈｕｔ it.", "今すぐ閉じる"),
            ("4", "ko", "Try again", "다시 시도"),
        ]
        rows = list(components(pairs, set()))
        self.assertEqual(len(rows), 6)
        self.assertEqual(len({group for group, _ in rows[:4]}), 1)
        held_out = list(components(pairs, {key("今すぐ閉じる")}))
        self.assertEqual({row["lang"] for _, row in held_out}, {"en", "ko"})

    def test_language_conflict_is_not_a_gold_label(self):
        rows = [("ui", "1", "a", "en", "Menu"), ("page", "2", "b", "fr", "MENU!")]
        self.assertIsNone(collect_external(rows, set())["menu"])
        self.assertEqual(list(components([("1", "fr", "Menu", "Menu")], set())), [])

    @skipUnless((ROOT / "corpus.json").exists(), "本地未准备完整语料")
    def test_materialized_splits(self):
        manifest = json.loads((ROOT / "corpus.json").read_bytes())
        seen, groups, ids = set(), set(), set()
        for bank in ("train", "dev", "blind", "page", "ui"):
            directory = "open" if bank in ("train", "dev") else "sealed"
            data = (ROOT / directory / f"{bank}.jsonl").read_bytes()
            self.assertEqual(digest(data), manifest[bank]["sha256"])
            current = set()
            start = len(seen)
            for line in data.splitlines():
                row = json.loads(line)
                current.add(row["group"])
                seen.add(key(row["text"]))
                ids.add(row["id"])
            self.assertEqual(len(seen) - start, manifest[bank]["size"])
            self.assertEqual(len(ids), len(seen))
            self.assertTrue(groups.isdisjoint(current))
            groups.update(current)
