"""单独准备未参与训练的其他语言，只使用未进入既有评测集的 Tessera 文档。"""
import json

import pyarrow.parquet as pq

from corpus import CODES, HERE, ROOT, SOURCES, collect_external, digest, key


def candidates(pages, blocked):
    for page in pages:
        group = "ts/" + page["doc_id"]
        if group in blocked:
            continue
        for i, span in enumerate(page["spans"]):
            lang = span["primary"]
            if not lang or span["labels"] != [lang] or span["any_language_ok"]:
                continue
            if lang.split("_")[0] not in CODES:
                yield "unseen", f"{group}/{i}", group, lang, span["text"]


def prepare():
    raw = ROOT / "raw/tessera.parquet"
    if digest(raw.read_bytes()) != SOURCES["sha256"][raw.name]:
        raise ValueError("Tessera 原文件不符")
    phrases = json.loads((HERE / "phrases.json").read_bytes())
    reserved = {key(text) for pair in phrases for text in pair}
    blocked = set()
    for bank, spec in json.loads((HERE / "splits.json").read_bytes()).items():
        directory = "open" if bank in ("train", "dev") else "sealed"
        data = (ROOT / directory / f"{bank}.jsonl").read_bytes()
        if digest(data) != spec["sha256"]:
            raise ValueError(f"分区 {bank} 不符")
        for line in data.splitlines():
            row = json.loads(line)
            reserved.add(key(row["text"]))
            if bank == "page":
                blocked.add(row["group"])
    pages = pq.read_table(raw, columns=["doc_id", "spans"]).to_pylist()
    unique = collect_external(candidates(pages, blocked), reserved)
    rows = [dict(id=uid, lang=lang, text=text, group=group)
            for _, uid, group, lang, text in filter(None, unique.values())]
    if not rows:
        raise ValueError("未找到独立的其他语种样本")
    path = ROOT / "sealed/unseen.jsonl"
    path.write_bytes("".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows).encode())
    print(len(rows), "条", len({r["group"] for r in rows}), "个文档",
          len({r["lang"] for r in rows}), "种语言和文字体系组合", digest(path.read_bytes()))


if __name__ == "__main__":
    prepare()
