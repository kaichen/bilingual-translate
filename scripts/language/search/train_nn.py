#!/usr/bin/env python3
"""只用训练集训练小型字符散列网络；不读取开发集或回归集。"""
import argparse
import json
from pathlib import Path
import numpy as np

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--linear', action='store_true', help='相同特征的无隐藏层对照')
options = parser.parse_args()
ROOT = Path('.agents/out/language-v1')
LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk']
DIM, HIDDEN, LIMIT = 1024, 24, 6000
rng = np.random.default_rng(701)
rows = [[] for _ in LANGS]
# 每种语言独立做 reservoir sampling，避免输入顺序引入偏差。
seen = [0] * len(LANGS)
for line in (ROOT / 'open/train.jsonl').open():
    row = json.loads(line)
    k = LANGS.index(row['lang'])
    seen[k] += 1
    if len(rows[k]) < LIMIT: rows[k].append(row['text'])
    else:
        i = rng.integers(seen[k])
        if i < LIMIT: rows[k][i] = row['text']
X = np.zeros((sum(map(len, rows)), DIM), dtype=np.float32)
y = np.empty(X.shape[0], dtype=np.int32)
r = 0
for k, bucket in enumerate(rows):
    for text in bucket:
        data = ' '.join(text.lower().split()).encode('utf-16-le')
        total = 0
        for n in (2, 3):
            for i in range(0, len(data)-2*n+1, 2):
                h = 2166136261
                for b in data[i:i+2*n]: h = ((h ^ b) * 16777619) & 0xffffffff
                X[r, h % DIM] += 1
                total += 1
        X[r] /= max(1, total) ** 0.5
        y[r] = k
        r += 1

if options.linear:
    W = np.zeros((DIM, len(LANGS)), np.float32)
    b = np.zeros(len(LANGS), np.float32)
    for epoch in range(8):
        for ix in np.array_split(rng.permutation(len(y)), max(1, len(y)//256)):
            x, target = X[ix], y[ix]
            p = x @ W + b
            p -= p.max(axis=1, keepdims=True)
            p = np.exp(p); p /= p.sum(axis=1, keepdims=True)
            p[np.arange(len(ix)), target] -= 1
            p /= len(ix)
            W -= 0.3 * (x.T @ p); b -= 0.3 * p.sum(axis=0)
        print('epoch', epoch + 1, flush=True)
    out = ROOT / 'search/linear.bin'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(b''.join(x.astype('<f4').tobytes() for x in (W, b)))
    print(f'{out}: {out.stat().st_size} bytes, {len(y)} samples')
else:
    W1 = (rng.standard_normal((DIM, HIDDEN)) * 0.08).astype(np.float32)
    b1 = np.zeros(HIDDEN, np.float32)
    W2 = (rng.standard_normal((HIDDEN, len(LANGS))) * 0.08).astype(np.float32)
    b2 = np.zeros(len(LANGS), np.float32)
    for epoch in range(8):
        for ix in np.array_split(rng.permutation(len(y)), max(1, len(y)//256)):
            x, target = X[ix], y[ix]
            h = np.tanh(x @ W1 + b1)
            z = h @ W2 + b2
            z -= z.max(axis=1, keepdims=True)
            p = np.exp(z); p /= p.sum(axis=1, keepdims=True)
            p[np.arange(len(ix)), target] -= 1
            p /= len(ix)
            dh = (p @ W2.T) * (1-h*h)
            W2 -= 0.3 * (h.T @ p); b2 -= 0.3 * p.sum(axis=0)
            W1 -= 0.3 * (x.T @ dh); b1 -= 0.3 * dh.sum(axis=0)
        print('epoch', epoch + 1, flush=True)
    out = ROOT / 'search/nn.bin'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(b''.join(x.astype('<f4').tobytes() for x in (W1, b1, W2, b2)))
    print(f'{out}: {out.stat().st_size} bytes, {len(y)} samples')
