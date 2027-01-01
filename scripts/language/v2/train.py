"""训练仅使用开放语料。比较相同特征、批大小和轮次下增添软件界面文案的影响。"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import unicodedata

import numpy as np

ROOT = Path(__file__).resolve().parents[3] / '.agents/out'
V2 = ROOT / 'language-v2'
LANGS = ['zh-Hans', 'en', 'ja', 'ko', 'fr', 'ru', 'de', 'es', 'it', 'pt', 'uk']
TRAIN = {
    'language-v1': 'e72e8c75bf52a6721a8d5325d8ea0c1e0b33096d0ec0985181ee4ec44f89ef5e',
    'language-v2': '32801394cc7e577e712dd4375cdedb49a254396fadc11a0f16a121fa8309affa',
}


def examples(extended):
    for name, digest in TRAIN.items():
        if not extended and name == 'language-v2':
            continue
        data = (ROOT / name / 'open/train.jsonl').read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError(f'训练分区不符 {name}')
        for line in data.splitlines():
            row = json.loads(line)
            yield row['text'], LANGS.index(row['lang'])


def features(text):
    # 码点 1–4 元组合，另加独立整词通道以强化短词证据。
    clean = unicodedata.normalize('NFC', text.lower())
    words = ''.join(c if c.isalpha() else ' ' for c in clean).split()
    chars = list(map(ord, ' ' + ' '.join(words) + ' '))
    ids = []
    for i in range(len(chars)):
        h = 2166136261
        for j in range(i, min(i + 4, len(chars))):
            h = ((h ^ chars[j]) * 16777619) & 0xffffffff
            if j > i or chars[j] != 32:
                ids.append((h ^ (h >> 16)) & 16383)
    for word in words:
        if 2 <= len(word) <= 24:
            h = 2246822519
            for ch in word:
                h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
            ids.append((h ^ (h >> 16)) & 16383)
    return np.array(ids, dtype=np.uint16)


def train(extended):
    rng = np.random.default_rng(4701)
    data, labels = [], []
    for text, lang in examples(extended):
        data.append(features(text))
        labels.append(lang)
    lengths = np.array([len(row) for row in data])
    y = np.array(labels)
    weights = np.zeros((16384, len(LANGS)), dtype='f')
    bias = np.zeros(len(LANGS), dtype='f')
    print(len(labels), '条训练文本', flush=True)
    for rate in [.20, .16, .12, .10, .08, .06, .04, .02]:
        errors = 0
        for ix in np.array_split(rng.permutation(len(y)), len(y) // 200):
            lens = lengths[ix]
            keys = np.concatenate([data[i] for i in ix])
            norm = np.sqrt(lens.astype('f'))[:, None]
            scores = np.add.reduceat(weights[keys], lens.cumsum() - lens, axis=0) / norm + bias
            errors += np.count_nonzero(scores.argmax(1) != y[ix])
            p = np.exp(scores - scores.max(1, keepdims=True))
            p /= p.sum(1, keepdims=True)
            p[np.arange(len(ix)), y[ix]] -= 1
            np.add.at(weights, keys, np.repeat(-rate * p / norm, lens, axis=0))
            bias -= p.mean(0) * .5
        print('步长', rate, '训练错误', errors, flush=True)
    scale = np.abs(weights).max(axis=0) / 127
    table = np.rint(weights / scale).astype('i1')
    path = V2 / ('domain.bin' if extended else 'control.bin')
    encoded = table.tobytes() + scale.astype('<f4').tobytes() + bias.astype('<f4').tobytes()
    path.write_bytes(encoded)
    print(path.name, len(encoded), sha256(encoded).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--control', action='store_true', help='仅训练旧语料，作为新增语料的对照')
    train(not parser.parse_args().control)
