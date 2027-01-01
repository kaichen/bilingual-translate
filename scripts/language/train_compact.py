"""训练端侧候选。权重占用受限时，用 int8 嵌入表保留更多字符特征。"""
import argparse
import json
from pathlib import Path

import numpy as np

ROOT = Path('.agents/out/language-v1')
LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk']
BUCKETS, HIDDEN = 16384, 12
rng = np.random.default_rng(701)


def features(text):
    clean = ''.join(c if c.isalpha() else ' ' for c in text.lower())
    letters = list(map(ord, ' ' + ' '.join(clean.split()) + ' '))
    ids = []
    for i in range(len(letters)):
        h = 2166136261
        for j in range(i, min(i + 4, len(letters))):
            h = ((h ^ letters[j]) * 16777619) & 0xffffffff
            if j > i or letters[j] != 32:
                ids.append((h ^ (h >> 16)) % BUCKETS)
    return np.array(ids, dtype=np.uint16)


parser = argparse.ArgumentParser(description=__doc__)
mode = parser.add_mutually_exclusive_group()
mode.add_argument('--linear', action='store_true', help='同样本、特征和批次的线性 softmax 对照')
mode.add_argument('--tiny', action='store_true', help='给按需调用留出预算的 8192 × 8 网络')
options = parser.parse_args()
linear = options.linear
if options.tiny:
    BUCKETS, HIDDEN = 8192, 8
features_by_row, targets = [], []
for line in (ROOT / 'open/train.jsonl').open(encoding='utf8'):
    row = json.loads(line)
    targets.append(LANGS.index(row['lang']))
    features_by_row.append(features(row['text']))
y = np.array(targets)
lengths = np.array([len(v) for v in features_by_row])
emb = rng.normal(0, 0.04, size=(BUCKETS, HIDDEN)).astype('f')
proj = rng.normal(0, 0.3, size=(HIDDEN, len(LANGS))).astype('f')
bias = np.zeros(len(LANGS), dtype='f')
# 先用相同方式初始化随机数流，确保两个模型看到相同顺序的样本。
if linear:
    emb = np.zeros((BUCKETS, len(LANGS)), dtype='f')
print(len(y), '个样本', int(lengths.sum()), '次特征命中', flush=True)
for epoch, rate in enumerate([.11, .09, .08, .06, .04, .02]):
    errors = 0
    for batch in np.array_split(rng.permutation(len(y)), 1500):
        lens = lengths[batch]
        denom = np.sqrt(lens.astype('f'))[:, None]
        ids = np.concatenate([features_by_row[i] for i in batch])
        pooled = np.add.reduceat(emb[ids], lens.cumsum() - lens, axis=0) / denom
        if linear:
            logits = pooled + bias
        else:
            hidden = np.tanh(pooled)
            logits = hidden @ proj + bias
        errors += np.count_nonzero(logits.argmax(1) != y[batch])
        p = np.exp(logits - logits.max(1, keepdims=True))
        p /= p.sum(1, keepdims=True)
        p[np.arange(len(batch)), y[batch]] -= 1
        if linear:
            grad = p / denom
        else:
            grad = (p @ proj.T) * (1 - hidden ** 2) / denom
            proj -= (hidden.T @ p) * (0.6 / len(batch))
        bias -= p.mean(0) * 0.6
        np.add.at(emb, ids, np.repeat(-rate * grad, lens, axis=0))
    print(epoch + 1, '轮训练错误', errors, flush=True)

# 每个隐藏通道独立量化；投影与偏置保持 float32。
scale = np.abs(emb).max(axis=0) / 127
quantized = np.rint(emb / scale).astype('i1')
dest = ROOT / ('wide-linear.bin' if linear else 'tiny.bin' if options.tiny else 'compact.bin')
tail = (scale, bias) if linear else (scale, proj, bias)
dest.write_bytes(quantized.tobytes() + b''.join(w.astype('<f4').tobytes() for w in tail))
print(dest.stat().st_size, 'bytes')
