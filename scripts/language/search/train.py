#!/usr/bin/env python3
"""仅使用训练分区生成字符 n-gram 朴素贝叶斯参数。"""
import json
from pathlib import Path
import numpy as np

ROOT = Path('.agents/out/language-v1')
N = 4096
LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk']
counts = np.ones((len(LANGS), N), dtype=np.float64)
for line in (ROOT / 'open/train.jsonl').open():
    row = json.loads(line)
    text = ' '.join(row['text'].lower().split())
    lang = LANGS.index(row['lang'])
    data = text.encode('utf-16-le')
    for n in (2, 3):
        for i in range(0, len(data)-2*n+1, 2):
            h = 2166136261
            # 训练和 JS 都按 UTF-16 码元窗口计算散列。
            for b in data[i:i+2*n]:
                h = ((h ^ b) * 16777619) & 0xffffffff
            counts[lang, h % N] += 1
logp = np.log(counts / counts.sum(axis=1, keepdims=True))
# 每个特征减去共同偏移不影响分类，量化后的权重为 int8。
weights = np.clip(np.rint((logp - logp.mean(axis=0)) * 12), -127, 127).astype(np.int8)
out = ROOT / 'search/code.bin'
out.parent.mkdir(parents=True, exist_ok=True)
out.write_bytes(weights.tobytes())
print(f'{out}: {out.stat().st_size} bytes')
