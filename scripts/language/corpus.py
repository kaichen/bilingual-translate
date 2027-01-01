"""准备离线语言实验。只在显式 --fetch 时联网，语料和留出集不进入扩展。"""
import argparse
import base64
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import unicodedata

import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1] / ".agents/out/language-v1"
SOURCES = json.loads((HERE / "sources.json").read_text())
CODES = dict(zip("eng fra jpn kor rus zho deu spa ita por ukr".split(),
                 "en fr ja ko ru zh-Hans de es it pt uk".split(), strict=True))


def digest(data):
    return sha256(data).hexdigest()


def fetch(raw, download):
    raw.mkdir(parents=True, exist_ok=True)
    for name, expected in SOURCES["sha256"].items():
        path = raw / name
        if not path.exists() and download:
            lang = path.stem.removeprefix("mw-")
            kind = "mediawiki" if name.startswith("mw-") else "tessera" if lang == "tessera" else "tatoeba"
            url = SOURCES[kind].format(lang=lang)
            data = subprocess.check_output(["curl", "-fsSL", "--retry", "3", "--connect-timeout", "20",
                                            "--max-time", "180", "--proto", "=https", url])
            if kind == "mediawiki":
                data = base64.b64decode(data)
            if digest(data) != expected:
                raise ValueError(f"下载校验失败 {name}")
            path.write_bytes(data)
        if not path.exists() or digest(path.read_bytes()) != expected:
            raise ValueError(f"缺失或不匹配 {path}，请检查文件或使用 --fetch")


def key(text):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text).casefold())


def eligible(text):
    return 3 <= len(text) <= 500 and any(c.isalpha() for c in text) and "://" not in text


def linked_rows(raw):
    for name in sorted(SOURCES["sha256"]):
        if not name.endswith(".parquet") or name == "tessera.parquet":
            continue
        lang = name.split(".")[0]
        number = 0
        for batch in pq.ParquetFile(raw / name).iter_batches(batch_size=16384):
            for en, other in zip(*[batch.column(k).to_pylist() for k in ("english", "non_english")], strict=True):
                yield f"{lang}/{number}", "zh-Hans" if lang == "zh" else lang, en, other
                number += 1


def external_rows(raw):
    # 网页界面文案只保留纯文本，排除插值、模板、链接和选择器。
    for path in sorted(raw.glob("mw-*.json")):
        if path.name not in SOURCES["sha256"]:
            continue
        lang = path.stem[3:].replace("zh-hans", "zh-Hans")
        for msg, text in json.loads(path.read_bytes()).items():
            if isinstance(text, str) and not re.search(r"[$<>{}\[\]|#\n]", text):
                yield "ui", f"mw/{msg}/{lang}", f"mw/{msg}", lang, text

    # 只保留语言明确的片段，不能把多标签、无语种或有歧义的字符串强行标成第一名。
    for page in pq.read_table(raw / "tessera.parquet", columns=["doc_id", "spans"]).to_pylist():
        for i, span in enumerate(page["spans"]):
            tag = span["primary"]
            if not tag or span["labels"] != [tag] or span["any_language_ok"]:
                continue
            lang = CODES.get(tag.split("_")[0])
            if lang:
                group = "ts/" + page["doc_id"]
                yield "page", f"{group}/{i}", group, lang, span["text"]


def collect_external(rows, reserved):
    # 相同规范化文本只计一次，丢弃跨语言重名项。
    entries = {}
    for bank, uid, group, lang, text in rows:
        text = text.strip()
        norm = key(text)
        if not eligible(text) or norm in reserved:
            continue
        if norm not in entries:
            entries[norm] = (bank, uid, group, lang, text)
        elif entries[norm] and entries[norm][3] != lang:
            entries[norm] = None
    return entries


def components(rows, reserved):
    # 对所有已知翻译边先求传递闭包，再抽样。跳过的中间译文依然可以连接两个原句。
    parent, entries = {}, {}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for uid, lang, en, other in rows:
        roots = []
        for code, text in (("en", en), (lang, other)):
            text = text.strip()
            norm = key(text)
            if not norm:
                continue
            parent.setdefault(norm, norm)
            roots.append(find(norm))
            if not eligible(text):
                continue
            if norm not in entries:
                entries[norm] = (uid, code, text)
            elif entries[norm] and entries[norm][1] != code:
                entries[norm] = None
        if len(roots) == 2:
            parent[max(roots)] = min(roots)
    blocked = {find(k) for k in reserved if k in parent}
    for norm, item in entries.items():
        if not item:
            continue
        root = find(norm)
        if root not in blocked:
            uid, lang, text = item
            yield digest(root.encode())[:32], dict(id=f"ta/{uid}/{lang}", lang=lang, text=text)


def sample(rows):
    # 排序依据与源文件的行序无关。先按连通组切分，再按语种分层抽样。
    pools = defaultdict(list)
    for group, row in rows:
        bucket = int(group[:8], 16) % 10
        split = "blind" if bucket == 0 else "dev" if bucket == 1 else "train"
        pools[split, row["lang"]].append((digest(row["text"].encode())[:32], group, row))
    for split in ("train", "dev", "blind"):
        for lang in sorted(CODES.values()):
            if split == "train":
                limit = {"en": 60000, "fr": 52000, "ja": 50000, "ru": 42000, "zh-Hans": 24000, "ko": 4000}.get(lang, 13600)
            else:
                limit = 400 if lang == "ko" else 1600 if lang in ("en", "fr", "ja", "ru", "zh-Hans") else 320
            pool = pools.pop((split, lang), [])
            if not pool:
                raise ValueError(f"空语种分区 {split}/{lang}")
            pool.sort(key=lambda item: item[0])
            for _, group, row in pool[:limit]:
                yield split, dict(**row, group=group)


def prepare(root, download):
    raw = root / "raw"
    fetch(raw, download)
    phrases = json.loads((HERE / "phrases.json").read_text())
    reserved = {key(text) for pair in phrases for text in pair}
    external = collect_external(external_rows(raw), reserved)
    banks = defaultdict(list)
    for item in external.values():
        if item:
            bank, uid, group, lang, text = item
            banks[bank].append(dict(id=uid, lang=lang, text=text, group=group))
    for bank, row in sample(components(linked_rows(raw), external.keys() | reserved)):
        banks[bank].append(row)

    manifest = {}
    frozen = json.loads((HERE / "splits.json").read_text())
    for bank in ("train", "dev", "blind", "ui", "page"):
        rows = banks[bank]
        if not rows:
            raise ValueError(f"空分区 {bank}")
        directory = root / ("open" if bank in ("train", "dev") else "sealed")
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / f"{bank}.jsonl"
        with path.open("wb") as file:
            for row in rows:
                file.write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
        manifest[bank] = dict(size=len(rows), languages=Counter(r["lang"] for r in rows),
                              groups=len({r["group"] for r in rows}), sha256=digest(path.read_bytes()))
        if not frozen[bank].items() <= manifest[bank].items():
            raise ValueError(f"分区 {bank} 与冻结版本不一致")
    output = json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    (root / "corpus.json").write_text(output, encoding="utf8")
    print(output, end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=ROOT, type=Path)
    parser.add_argument("--fetch", action="store_true", help="下载缺失的固定版本分片")
    options = parser.parse_args()
    prepare(options.root, options.fetch)
