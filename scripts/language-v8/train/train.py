"""v8 字系拆分 MoE 确定性训练与裁剪 int8 量化管线（仅使用开放训练语料）。

用法：
  agent-python scripts/language-v8/train/train.py
  agent-python scripts/language-v8/train/train.py --latin-word-buckets 8192 --out .agents/out/language-v8/v8.bin
"""
from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import struct
import time

import numpy as np

from features import (
    BITSET_BYTES,
    BITSET_KIND_FREQUENT,
    BITSET_KIND_TRIGRAM,
    BITSET_KIND_WORD,
    BITSET_LANGS,
    CYR_LANGS,
    HAN_LANGS,
    HEADER_SIZE,
    LATIN_LANGS,
    MAX_BYTES,
    MAX_CHARS,
    extract_bitset_ids,
    extract_cyr_features,
    extract_han_features,
    extract_latin_features,
    is_cyrillic,
    is_han,
    is_kana,
    is_latin,
    pack_header,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
TRAIN_FILES = (
    ('v1', 'language-v1/open/train.jsonl', 'e72e8c75bf52a6721a8d5325d8ea0c1e0b33096d0ec0985181ee4ec44f89ef5e'),
    ('v2', 'language-v2/open/train.jsonl', '32801394cc7e577e712dd4375cdedb49a254396fadc11a0f16a121fa8309affa'),
    ('v3', 'language-v3/open/kde.jsonl', None),
)
DEV_FILES = ('ui', 'prose', 'wiki')


def resolve_data_root(explicit: str | None) -> Path:
    if explicit:
        p = Path(explicit)
        if not p.exists():
            raise FileNotFoundError(f'数据根目录不存在: {p}')
        return p
    local = REPO_ROOT / '.agents/out'
    if (local / 'language-v1/open/train.jsonl').exists():
        return local
    # git worktree 回退到主仓库 .agents/out
    git_file = REPO_ROOT / '.git'
    if git_file.is_file():
        line = git_file.read_text().strip()
        if line.startswith('gitdir:'):
            gitdir = Path(line.split(':', 1)[1].strip())
            # .../MainRepo/.git/worktrees/<name> -> MainRepo
            if 'worktrees' in gitdir.parts:
                idx = gitdir.parts.index('worktrees')
                main_repo = Path(*gitdir.parts[:idx - 1])
                candidate = main_repo / '.agents/out'
                if (candidate / 'language-v1/open/train.jsonl').exists():
                    return candidate
    raise FileNotFoundError('未找到开放训练语料目录 .agents/out，请传 --data-root')


def verify_sha256(path: Path, expected: str | None) -> None:
    if expected is None:
        return
    h = sha256(path.read_bytes()).hexdigest()
    if h != expected:
        raise ValueError(f'训练文件校验和不符 {path}: {h} != {expected}')


def quantize_column_mse(col: np.ndarray, percentiles=(98.5, 99.0, 99.5, 99.7, 99.8, 99.9, 99.95, 100.0)) -> tuple[np.ndarray, float, float]:
    """按非零权重分位数扫描裁剪阈值，最小化量化 MSE 并消除 2-bit 坍缩。"""
    nz = np.abs(col[col != 0])
    if nz.size == 0:
        return np.zeros_like(col, dtype=np.int8), 1.0, 100.0
    best_mse = float('inf')
    best_q = None
    best_scale = 1.0
    best_p = 100.0
    for p in percentiles:
        clip_val = float(np.percentile(nz, p))
        if clip_val <= 1e-12:
            continue
        scale = clip_val / 127.0
        q = np.clip(np.rint(col / scale), -127, 127).astype(np.int8)
        recon = q.astype(np.float32) * scale
        mse = float(np.mean((col - recon) ** 2))
        if mse < best_mse:
            best_mse = mse
            best_q = q
            best_scale = scale
            best_p = p
    if best_q is None:
        return np.zeros_like(col, dtype=np.int8), 1.0, 100.0
    return best_q, best_scale, best_p


def quantize_table(weights: np.ndarray, label: str, names: tuple[str, ...]) -> tuple[np.ndarray, list[float]]:
    if weights.ndim == 1:
        q, scale, p = quantize_column_mse(weights)
        le3 = float(np.mean(np.abs(q) <= 3) * 100)
        p99 = float(np.percentile(np.abs(q), 99))
        print(f'  [quant] {label:12s} clip=p{p:.2f} scale={scale:.6f} |<=3|={le3:5.1f}% p99={p99:5.1f} max={int(np.abs(q).max()):3d}')
        return q, [scale]
    out = np.empty_like(weights, dtype=np.int8)
    scales: list[float] = []
    for c, name in enumerate(names):
        q, scale, p = quantize_column_mse(weights[:, c])
        out[:, c] = q
        scales.append(scale)
        le3 = float(np.mean(np.abs(q) <= 3) * 100)
        p99 = float(np.percentile(np.abs(q), 99))
        print(f'  [quant] {label:12s} {name:7s} clip=p{p:.2f} scale={scale:.6f} |<=3|={le3:5.1f}% p99={p99:5.1f} max={int(np.abs(q).max()):3d}')
    return out, scales


def build_balanced_weights(
    sources: list[str],
    labels: np.ndarray,
    num_classes: int,
    source_ratios: dict[str, float],
    extra_group: list[str] | None = None,
) -> np.ndarray:
    """类别等权 + 来源配比权重（可选 extra_group 如 ja:pure_han / ja:with_kana）。"""
    n = len(labels)
    sw = np.zeros(n, dtype=np.float32)
    counts: Counter[tuple[int, str]] = Counter()
    groups = [extra_group[i] if extra_group is not None else sources[i] for i in range(n)]
    for i in range(n):
        counts[(int(labels[i]), groups[i])] += 1

    for c in range(num_classes):
        present = {g: counts[(c, g)] for (cc, g) in counts if cc == c and counts[(c, g)] > 0}
        if not present:
            continue
        # 若该类别有匹配 source_ratios 的组，按比例分配；否则均分
        r_sum = sum(source_ratios.get(g, 0.0) for g in present)
        if r_sum <= 0:
            group_mass = {g: 1.0 / len(present) for g in present}
        else:
            group_mass = {g: source_ratios.get(g, 0.0) / r_sum for g in present}
        for i in range(n):
            if labels[i] == c:
                g = groups[i]
                sw[i] = group_mass[g] / present[g]
    # 归一化使 mean(sw) = 1.0，便于统一 lr / wd
    sw *= (n / float(sw.sum()))
    return sw


def train_multiclass_sgd(
    char_ids_list: list[np.ndarray],
    word_ids_list: list[np.ndarray],
    labels: np.ndarray,
    sample_weights: np.ndarray,
    *,
    num_classes: int,
    char_buckets: int,
    word_buckets: int,
    epochs: int,
    batch_size: int,
    lr: float,
    weight_decay: float,
    momentum: float = 0.9,
    seed: int = 4701,
    name: str = 'latin',
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """双通道（char + word 独立分桶与 sqrt 归一化）batch 归一化类别平衡 SGD + 动量 + L2 正则。"""
    rng = np.random.default_rng(seed)
    n = len(labels)
    wc = np.zeros((char_buckets, num_classes), dtype=np.float32)
    ww = np.zeros((word_buckets, num_classes), dtype=np.float32)
    b = np.zeros(num_classes, dtype=np.float32)
    vc = np.zeros_like(wc)
    vw = np.zeros_like(ww)
    vb = np.zeros_like(b)

    c_lens = np.fromiter((len(x) for x in char_ids_list), dtype=np.int32, count=n)
    w_lens = np.fromiter((len(x) for x in word_ids_list), dtype=np.int32, count=n)
    c_flat = np.concatenate(char_ids_list).astype(np.int32)
    w_flat = np.concatenate(word_ids_list).astype(np.int32) if w_lens.sum() > 0 else np.empty(0, dtype=np.int32)
    c_off = np.zeros(n + 1, dtype=np.int64)
    w_off = np.zeros(n + 1, dtype=np.int64)
    np.cumsum(c_lens, out=c_off[1:])
    np.cumsum(w_lens, out=w_off[1:])
    c_inv_norm = 1.0 / np.sqrt(np.maximum(1, c_lens)).astype(np.float32)
    w_inv_norm = np.where(w_lens > 0, 1.0 / np.sqrt(np.maximum(1, w_lens)), 0.0).astype(np.float32)

    steps_per_epoch = max(1, n // batch_size)
    total_steps = epochs * steps_per_epoch
    step = 0

    for ep in range(epochs):
        t0 = time.time()
        perm = rng.permutation(n)
        err_cnt = 0
        loss_sum = 0.0
        for s in range(steps_per_epoch):
            ix = perm[s * batch_size:(s + 1) * batch_size]
            bs = len(ix)
            step += 1
            prog = (step - 1) / max(1, total_steps - 1)
            cur_lr = lr * (0.05 + 0.95 * 0.5 * (1.0 + np.cos(np.pi * prog)))

            blc = c_lens[ix]
            blw = w_lens[ix]
            c_tot = int(blc.sum())
            w_tot = int(blw.sum())

            bc_keys = np.empty(c_tot, dtype=np.int32)
            pos = 0
            for idx in ix:
                a0, a1 = c_off[idx], c_off[idx + 1]
                ln = a1 - a0
                bc_keys[pos:pos + ln] = c_flat[a0:a1]
                pos += ln

            c_starts = np.cumsum(blc) - blc
            c_scores = np.add.reduceat(wc[bc_keys], c_starts, axis=0) * c_inv_norm[ix, None]

            if w_tot > 0:
                bw_keys = np.empty(w_tot, dtype=np.int32)
                w_row_idx = np.empty(w_tot, dtype=np.int32)
                pos = 0
                for ri, idx in enumerate(ix):
                    a0, a1 = w_off[idx], w_off[idx + 1]
                    ln = a1 - a0
                    if ln > 0:
                        bw_keys[pos:pos + ln] = w_flat[a0:a1]
                        w_row_idx[pos:pos + ln] = ri
                        pos += ln
                nz_rows = np.flatnonzero(blw > 0)
                nz_lens = blw[nz_rows]
                nz_starts = np.cumsum(nz_lens) - nz_lens
                w_scores = np.zeros((bs, num_classes), dtype=np.float32)
                w_scores[nz_rows] = np.add.reduceat(ww[bw_keys], nz_starts, axis=0) * w_inv_norm[ix[nz_rows], None]
            else:
                w_scores = 0.0

            scores = c_scores + w_scores + b
            yb = labels[ix]
            err_cnt += int(np.count_nonzero(scores.argmax(axis=1) != yb))

            shifted = scores - scores.max(axis=1, keepdims=True)
            exp_s = np.exp(shifted)
            probs = exp_s / exp_s.sum(axis=1, keepdims=True)
            swb = sample_weights[ix]
            sw_sum = float(swb.sum())
            p_true = np.clip(probs[np.arange(bs), yb], 1e-12, 1.0)
            loss_sum += float(-np.sum(swb * np.log(p_true))) / sw_sum

            dscores = probs
            dscores[np.arange(bs), yb] -= 1.0
            dscores *= (swb / sw_sum)[:, None]

            gc_scale = dscores * c_inv_norm[ix, None]
            gc_row_rep = np.repeat(np.arange(bs, dtype=np.int32), blc)
            gc = np.empty_like(wc)
            for c in range(num_classes):
                gc[:, c] = np.bincount(bc_keys, weights=gc_scale[gc_row_rep, c], minlength=char_buckets)

            if w_tot > 0:
                gw_scale = dscores * w_inv_norm[ix, None]
                gw = np.empty_like(ww)
                for c in range(num_classes):
                    gw[:, c] = np.bincount(bw_keys, weights=gw_scale[w_row_idx, c], minlength=word_buckets)
            else:
                gw = np.zeros_like(ww)

            gb = dscores.sum(axis=0)

            # L2 正则化 + 动量 SGD（保持零均值对称性，杜绝 AdamW 偏置漂移）
            gc += weight_decay * wc
            gw += weight_decay * ww
            vc *= momentum; vc += gc
            vw *= momentum; vw += gw
            vb *= momentum; vb += gb
            wc -= cur_lr * vc
            ww -= cur_lr * vw
            b -= (cur_lr * 0.25) * vb

        tot_seen = steps_per_epoch * batch_size
        print(f'  [{name}] epoch {ep + 1}/{epochs}: loss={loss_sum / steps_per_epoch:.4f} err={err_cnt}/{tot_seen} ({err_cnt / tot_seen * 100:.2f}%) {time.time() - t0:.1f}s', flush=True)
    return wc, ww, b


def train_binary_sgd(
    char_ids_list: list[np.ndarray],
    word_ids_list: list[np.ndarray] | None,
    labels: np.ndarray,
    sample_weights: np.ndarray,
    *,
    char_buckets: int,
    word_buckets: int,
    epochs: int,
    batch_size: int,
    lr: float,
    weight_decay: float,
    momentum: float = 0.9,
    seed: int = 4701,
    name: str = 'bin',
) -> tuple[np.ndarray, np.ndarray | None, float]:
    """二分类（+ = 类别0，- = 类别1）batch 归一化类别平衡 SGD + 动量 + L2 正则。"""
    rng = np.random.default_rng(seed)
    n = len(labels)
    y_bin = np.where(labels == 0, 1.0, 0.0).astype(np.float32)
    wc = np.zeros(char_buckets, dtype=np.float32)
    vc = np.zeros_like(wc)
    has_word = word_ids_list is not None and word_buckets > 0
    ww = np.zeros(word_buckets, dtype=np.float32) if has_word else None
    vw = np.zeros_like(ww) if has_word else None
    b = 0.0
    vb = 0.0

    c_lens = np.fromiter((len(x) for x in char_ids_list), dtype=np.int32, count=n)
    c_flat = np.concatenate(char_ids_list).astype(np.int32)
    c_off = np.zeros(n + 1, dtype=np.int64)
    np.cumsum(c_lens, out=c_off[1:])
    c_inv_norm = 1.0 / np.sqrt(np.maximum(1, c_lens)).astype(np.float32)

    if has_word:
        assert word_ids_list is not None
        w_lens = np.fromiter((len(x) for x in word_ids_list), dtype=np.int32, count=n)
        w_flat = np.concatenate(word_ids_list).astype(np.int32) if w_lens.sum() > 0 else np.empty(0, dtype=np.int32)
        w_off = np.zeros(n + 1, dtype=np.int64)
        np.cumsum(w_lens, out=w_off[1:])
        w_inv_norm = np.where(w_lens > 0, 1.0 / np.sqrt(np.maximum(1, w_lens)), 0.0).astype(np.float32)

    steps_per_epoch = max(1, n // batch_size)
    total_steps = epochs * steps_per_epoch
    step = 0

    for ep in range(epochs):
        t0 = time.time()
        perm = rng.permutation(n)
        err_cnt = 0
        loss_sum = 0.0
        for s in range(steps_per_epoch):
            ix = perm[s * batch_size:(s + 1) * batch_size]
            bs = len(ix)
            step += 1
            prog = (step - 1) / max(1, total_steps - 1)
            cur_lr = lr * (0.05 + 0.95 * 0.5 * (1.0 + np.cos(np.pi * prog)))

            blc = c_lens[ix]
            c_tot = int(blc.sum())
            bc_keys = np.empty(c_tot, dtype=np.int32)
            pos = 0
            for idx in ix:
                a0, a1 = c_off[idx], c_off[idx + 1]
                ln = a1 - a0
                bc_keys[pos:pos + ln] = c_flat[a0:a1]
                pos += ln
            c_starts = np.cumsum(blc) - blc
            scores = np.add.reduceat(wc[bc_keys], c_starts) * c_inv_norm[ix] + b

            w_tot = 0
            if has_word:
                blw = w_lens[ix]
                w_tot = int(blw.sum())
                if w_tot > 0:
                    bw_keys = np.empty(w_tot, dtype=np.int32)
                    w_row_idx = np.empty(w_tot, dtype=np.int32)
                    pos = 0
                    for ri, idx in enumerate(ix):
                        a0, a1 = w_off[idx], w_off[idx + 1]
                        ln = a1 - a0
                        if ln > 0:
                            bw_keys[pos:pos + ln] = w_flat[a0:a1]
                            w_row_idx[pos:pos + ln] = ri
                            pos += ln
                    nz_rows = np.flatnonzero(blw > 0)
                    nz_lens = blw[nz_rows]
                    nz_starts = np.cumsum(nz_lens) - nz_lens
                    scores[nz_rows] += np.add.reduceat(ww[bw_keys], nz_starts) * w_inv_norm[ix[nz_rows]]

            yb = y_bin[ix]
            preds = (scores >= 0.0).astype(np.float32)
            err_cnt += int(np.count_nonzero(preds != yb))

            prob = np.where(scores >= 0, 1.0 / (1.0 + np.exp(-scores)), np.exp(scores) / (1.0 + np.exp(scores)))
            swb = sample_weights[ix]
            sw_sum = float(swb.sum())
            bce = np.maximum(scores, 0.0) - scores * yb + np.log1p(np.exp(-np.abs(scores)))
            loss_sum += float(np.sum(swb * bce)) / sw_sum

            dscores = (prob - yb) * (swb / sw_sum)
            gc_row_rep = np.repeat(np.arange(bs, dtype=np.int32), blc)
            gc = np.bincount(bc_keys, weights=(dscores * c_inv_norm[ix])[gc_row_rep], minlength=char_buckets).astype(np.float32)
            gc += weight_decay * wc
            vc *= momentum; vc += gc
            wc -= cur_lr * vc

            if has_word:
                if w_tot > 0:
                    gw = np.bincount(bw_keys, weights=(dscores * w_inv_norm[ix])[w_row_idx], minlength=word_buckets).astype(np.float32)
                else:
                    gw = np.zeros(word_buckets, dtype=np.float32)
                gw += weight_decay * ww
                vw *= momentum; vw += gw
                ww -= cur_lr * vw

            gb = float(dscores.sum())
            vb = momentum * vb + gb
            b -= (cur_lr * 0.25) * vb

        tot_seen = steps_per_epoch * batch_size
        print(f'  [{name}] epoch {ep + 1}/{epochs}: loss={loss_sum / steps_per_epoch:.4f} err={err_cnt}/{tot_seen} ({err_cnt / tot_seen * 100:.2f}%) {time.time() - t0:.1f}s', flush=True)
    return wc, ww, float(b)


def train_multiclass_adamw(
    char_ids_list: list[np.ndarray],
    word_ids_list: list[np.ndarray],
    labels: np.ndarray,
    sample_weights: np.ndarray,
    *,
    num_classes: int,
    char_buckets: int,
    word_buckets: int,
    epochs: int,
    batch_size: int,
    lr: float,
    weight_decay: float,
    seed: int,
    name: str,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """双通道（char + word 独立分桶与 sqrt 归一化）类别平衡 AdamW + L2 正则训练。"""
    rng = np.random.default_rng(seed)
    n = len(labels)
    wc = np.zeros((char_buckets, num_classes), dtype=np.float32)
    ww = np.zeros((word_buckets, num_classes), dtype=np.float32)
    b = np.zeros(num_classes, dtype=np.float32)

    mc = np.zeros_like(wc); vc = np.zeros_like(wc)
    mw = np.zeros_like(ww); vw = np.zeros_like(ww)
    mb = np.zeros_like(b); vb = np.zeros_like(b)
    beta1, beta2, eps = 0.9, 0.999, 1e-8

    # 预构建 CSR，加速批次切片
    c_lens = np.fromiter((len(x) for x in char_ids_list), dtype=np.int32, count=n)
    w_lens = np.fromiter((len(x) for x in word_ids_list), dtype=np.int32, count=n)
    c_flat = np.concatenate(char_ids_list).astype(np.int32)
    w_flat = np.concatenate(word_ids_list).astype(np.int32) if w_lens.sum() > 0 else np.empty(0, dtype=np.int32)
    c_off = np.zeros(n + 1, dtype=np.int64)
    w_off = np.zeros(n + 1, dtype=np.int64)
    np.cumsum(c_lens, out=c_off[1:])
    np.cumsum(w_lens, out=w_off[1:])
    c_inv_norm = 1.0 / np.sqrt(np.maximum(1, c_lens)).astype(np.float32)
    w_inv_norm = np.where(w_lens > 0, 1.0 / np.sqrt(np.maximum(1, w_lens)), 0.0).astype(np.float32)

    steps_per_epoch = max(1, n // batch_size)
    total_steps = epochs * steps_per_epoch
    step = 0

    for ep in range(epochs):
        t0 = time.time()
        perm = rng.permutation(n)
        err_cnt = 0
        loss_sum = 0.0
        for s in range(steps_per_epoch):
            ix = perm[s * batch_size:(s + 1) * batch_size]
            bs = len(ix)
            step += 1
            # cosine LR decay -> 5%
            prog = (step - 1) / max(1, total_steps - 1)
            cur_lr = lr * (0.05 + 0.95 * 0.5 * (1.0 + np.cos(np.pi * prog)))

            # 组装批次 char/word indices
            blc = c_lens[ix]
            blw = w_lens[ix]
            c_tot = int(blc.sum())
            w_tot = int(blw.sum())

            bc_keys = np.empty(c_tot, dtype=np.int32)
            pos = 0
            for idx in ix:
                a0, a1 = c_off[idx], c_off[idx + 1]
                ln = a1 - a0
                bc_keys[pos:pos + ln] = c_flat[a0:a1]
                pos += ln

            c_starts = np.cumsum(blc) - blc
            c_scores = np.add.reduceat(wc[bc_keys], c_starts, axis=0) * c_inv_norm[ix, None]

            if w_tot > 0:
                bw_keys = np.empty(w_tot, dtype=np.int32)
                w_row_idx = np.empty(w_tot, dtype=np.int32)
                pos = 0
                for ri, idx in enumerate(ix):
                    a0, a1 = w_off[idx], w_off[idx + 1]
                    ln = a1 - a0
                    if ln > 0:
                        bw_keys[pos:pos + ln] = w_flat[a0:a1]
                        w_row_idx[pos:pos + ln] = ri
                        pos += ln
                # 仅对有词行 reduceat（避免 blw=0 的行下标问题）
                nz_rows = np.flatnonzero(blw > 0)
                nz_lens = blw[nz_rows]
                nz_starts = np.cumsum(nz_lens) - nz_lens
                w_scores = np.zeros((bs, num_classes), dtype=np.float32)
                w_scores[nz_rows] = np.add.reduceat(ww[bw_keys], nz_starts, axis=0) * w_inv_norm[ix[nz_rows], None]
            else:
                w_scores = 0.0

            scores = c_scores + w_scores + b
            yb = labels[ix]
            err_cnt += int(np.count_nonzero(scores.argmax(axis=1) != yb))

            shifted = scores - scores.max(axis=1, keepdims=True)
            exp_s = np.exp(shifted)
            probs = exp_s / exp_s.sum(axis=1, keepdims=True)
            swb = sample_weights[ix]
            sw_sum = float(swb.sum())
            p_true = np.clip(probs[np.arange(bs), yb], 1e-12, 1.0)
            loss_sum += float(-np.sum(swb * np.log(p_true))) / sw_sum

            dscores = probs
            dscores[np.arange(bs), yb] -= 1.0
            dscores *= (swb / sw_sum)[:, None]

            gc_scale = dscores * c_inv_norm[ix, None]
            gc_row_rep = np.repeat(np.arange(bs, dtype=np.int32), blc)
            gc = np.empty_like(wc)
            for c in range(num_classes):
                gc[:, c] = np.bincount(bc_keys, weights=gc_scale[gc_row_rep, c], minlength=char_buckets)

            if w_tot > 0:
                gw_scale = dscores * w_inv_norm[ix, None]
                gw = np.empty_like(ww)
                for c in range(num_classes):
                    gw[:, c] = np.bincount(bw_keys, weights=gw_scale[w_row_idx, c], minlength=word_buckets)
            else:
                gw = np.zeros_like(ww)

            gb = dscores.sum(axis=0)

            # Decoupled AdamW
            bc1 = 1.0 - beta1 ** step
            bc2 = 1.0 - beta2 ** step
            step_lr = cur_lr * (np.sqrt(bc2) / bc1)
            wd_factor = 1.0 - cur_lr * weight_decay

            wc *= wd_factor
            mc *= beta1; mc += (1.0 - beta1) * gc
            vc *= beta2; vc += (1.0 - beta2) * (gc * gc)
            wc -= step_lr * mc / (np.sqrt(vc) + eps)

            ww *= wd_factor
            mw *= beta1; mw += (1.0 - beta1) * gw
            vw *= beta2; vw += (1.0 - beta2) * (gw * gw)
            ww -= step_lr * mw / (np.sqrt(vw) + eps)

            mb *= beta1; mb += (1.0 - beta1) * gb
            vb *= beta2; vb += (1.0 - beta2) * (gb * gb)
            b -= step_lr * mb / (np.sqrt(vb) + eps)

        tot_seen = steps_per_epoch * batch_size
        print(f'  [{name}] epoch {ep + 1}/{epochs}: loss={loss_sum / steps_per_epoch:.4f} err={err_cnt}/{tot_seen} ({err_cnt / tot_seen * 100:.2f}%) {time.time() - t0:.1f}s', flush=True)
    return wc, ww, b


def train_binary_adamw(
    char_ids_list: list[np.ndarray],
    word_ids_list: list[np.ndarray] | None,
    labels: np.ndarray,
    sample_weights: np.ndarray,
    *,
    char_buckets: int,
    word_buckets: int,
    epochs: int,
    batch_size: int,
    lr: float,
    weight_decay: float,
    seed: int,
    name: str,
) -> tuple[np.ndarray, np.ndarray | None, float]:
    """二分类（+ = 类别0，- = 类别1）类别平衡 AdamW + L2 正则训练。"""
    rng = np.random.default_rng(seed)
    n = len(labels)
    y_bin = np.where(labels == 0, 1.0, 0.0).astype(np.float32)
    wc = np.zeros(char_buckets, dtype=np.float32)
    mc = np.zeros_like(wc); vc = np.zeros_like(wc)
    has_word = word_ids_list is not None and word_buckets > 0
    ww = np.zeros(word_buckets, dtype=np.float32) if has_word else None
    mw = np.zeros_like(ww) if has_word else None
    vw = np.zeros_like(ww) if has_word else None
    b = 0.0; mb = 0.0; vb = 0.0
    beta1, beta2, eps = 0.9, 0.999, 1e-8

    c_lens = np.fromiter((len(x) for x in char_ids_list), dtype=np.int32, count=n)
    c_flat = np.concatenate(char_ids_list).astype(np.int32)
    c_off = np.zeros(n + 1, dtype=np.int64)
    np.cumsum(c_lens, out=c_off[1:])
    c_inv_norm = 1.0 / np.sqrt(np.maximum(1, c_lens)).astype(np.float32)

    if has_word:
        assert word_ids_list is not None
        w_lens = np.fromiter((len(x) for x in word_ids_list), dtype=np.int32, count=n)
        w_flat = np.concatenate(word_ids_list).astype(np.int32) if w_lens.sum() > 0 else np.empty(0, dtype=np.int32)
        w_off = np.zeros(n + 1, dtype=np.int64)
        np.cumsum(w_lens, out=w_off[1:])
        w_inv_norm = np.where(w_lens > 0, 1.0 / np.sqrt(np.maximum(1, w_lens)), 0.0).astype(np.float32)

    steps_per_epoch = max(1, n // batch_size)
    total_steps = epochs * steps_per_epoch
    step = 0

    for ep in range(epochs):
        t0 = time.time()
        perm = rng.permutation(n)
        err_cnt = 0
        loss_sum = 0.0
        for s in range(steps_per_epoch):
            ix = perm[s * batch_size:(s + 1) * batch_size]
            bs = len(ix)
            step += 1
            prog = (step - 1) / max(1, total_steps - 1)
            cur_lr = lr * (0.05 + 0.95 * 0.5 * (1.0 + np.cos(np.pi * prog)))

            blc = c_lens[ix]
            c_tot = int(blc.sum())
            bc_keys = np.empty(c_tot, dtype=np.int32)
            pos = 0
            for idx in ix:
                a0, a1 = c_off[idx], c_off[idx + 1]
                ln = a1 - a0
                bc_keys[pos:pos + ln] = c_flat[a0:a1]
                pos += ln
            c_starts = np.cumsum(blc) - blc
            scores = np.add.reduceat(wc[bc_keys], c_starts) * c_inv_norm[ix] + b

            w_tot = 0
            if has_word:
                blw = w_lens[ix]
                w_tot = int(blw.sum())
                if w_tot > 0:
                    bw_keys = np.empty(w_tot, dtype=np.int32)
                    w_row_idx = np.empty(w_tot, dtype=np.int32)
                    pos = 0
                    for ri, idx in enumerate(ix):
                        a0, a1 = w_off[idx], w_off[idx + 1]
                        ln = a1 - a0
                        if ln > 0:
                            bw_keys[pos:pos + ln] = w_flat[a0:a1]
                            w_row_idx[pos:pos + ln] = ri
                            pos += ln
                    nz_rows = np.flatnonzero(blw > 0)
                    nz_lens = blw[nz_rows]
                    nz_starts = np.cumsum(nz_lens) - nz_lens
                    scores[nz_rows] += np.add.reduceat(ww[bw_keys], nz_starts) * w_inv_norm[ix[nz_rows]]

            yb = y_bin[ix]
            preds = (scores >= 0.0).astype(np.float32)
            err_cnt += int(np.count_nonzero(preds != yb))

            # numerically stable sigmoid + BCE
            prob = np.where(scores >= 0, 1.0 / (1.0 + np.exp(-scores)), np.exp(scores) / (1.0 + np.exp(scores)))
            swb = sample_weights[ix]
            sw_sum = float(swb.sum())
            bce = np.maximum(scores, 0.0) - scores * yb + np.log1p(np.exp(-np.abs(scores)))
            loss_sum += float(np.sum(swb * bce)) / sw_sum

            dscores = (prob - yb) * (swb / sw_sum)
            gc_row_rep = np.repeat(np.arange(bs, dtype=np.int32), blc)
            gc = np.bincount(bc_keys, weights=(dscores * c_inv_norm[ix])[gc_row_rep], minlength=char_buckets).astype(np.float32)

            bc1 = 1.0 - beta1 ** step
            bc2 = 1.0 - beta2 ** step
            step_lr = cur_lr * (np.sqrt(bc2) / bc1)
            wd_factor = 1.0 - cur_lr * weight_decay

            wc *= wd_factor
            mc *= beta1; mc += (1.0 - beta1) * gc
            vc *= beta2; vc += (1.0 - beta2) * (gc * gc)
            wc -= step_lr * mc / (np.sqrt(vc) + eps)

            if has_word:
                if w_tot > 0:
                    gw = np.bincount(bw_keys, weights=(dscores * w_inv_norm[ix])[w_row_idx], minlength=word_buckets).astype(np.float32)
                else:
                    gw = np.zeros(word_buckets, dtype=np.float32)
                ww *= wd_factor
                mw *= beta1; mw += (1.0 - beta1) * gw
                vw *= beta2; vw += (1.0 - beta2) * (gw * gw)
                ww -= step_lr * mw / (np.sqrt(vw) + eps)

            gb = float(dscores.sum())
            mb = beta1 * mb + (1.0 - beta1) * gb
            vb = beta2 * vb + (1.0 - beta2) * (gb * gb)
            b -= step_lr * mb / (np.sqrt(vb) + eps)

        tot_seen = steps_per_epoch * batch_size
        print(f'  [{name}] epoch {ep + 1}/{epochs}: loss={loss_sum / steps_per_epoch:.4f} err={err_cnt}/{tot_seen} ({err_cnt / tot_seen * 100:.2f}%) {time.time() - t0:.1f}s', flush=True)
    return wc, ww, float(b)


def pack_bitset(counter: Counter[int], top_k: int) -> bytes:
    """将 top-K 哈希桶打包为 65536-bit little-endian uint32 位图（8192 B）。"""
    words = np.zeros(BITSET_BYTES // 4, dtype=np.uint32)
    # 稳定排序：频次降序，桶号升序（保证 100% 确定性）
    top = sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))[:top_k]
    for bit, _ in top:
        words[bit >> 5] |= np.uint32(1 << (bit & 31))
    return words.tobytes()


def evaluate_quantized_on_dev(
    data_root: Path,
    lc_q: np.ndarray, lc_scales: list[float],
    lw_q: np.ndarray, lw_scales: list[float],
    l_bias: np.ndarray,
    cc_q: np.ndarray, cc_scale: float,
    cw_q: np.ndarray, cw_scale: float,
    c_bias: float,
    hc_q: np.ndarray, hc_scale: float,
    h_bias: float,
    latin_char_buckets: int,
    latin_word_buckets: int,
    cyr_char_buckets: int,
    cyr_word_buckets: int,
    han_char_buckets: int,
    max_chars: int = MAX_CHARS,
) -> dict[str, dict[str, tuple[int, int]]]:
    """在开放开发集 ui/prose/wiki 上评估量化后各字系专家原始分类错误率。"""
    lc_f = lc_q.astype(np.float32) * np.array(lc_scales, dtype=np.float32)
    lw_f = lw_q.astype(np.float32) * np.array(lw_scales, dtype=np.float32)
    cc_f = cc_q.astype(np.float32) * cc_scale
    cw_f = cw_q.astype(np.float32) * cw_scale
    hc_f = hc_q.astype(np.float32) * hc_scale
    results: dict[str, dict[str, tuple[int, int]]] = {}
    print('\n=== 开放开发集量化后各专家原始错误率（无决策阈值）===')
    for split in DEV_FILES:
        stats = {'lat': [0, 0], 'cyr': [0, 0], 'han': [0, 0], 'han_pure': [0, 0], 'han_kana': [0, 0]}
        with open(data_root / f'language-v2/open/{split}.jsonl', 'rb') as f:
            for line in f:
                r = json.loads(line)
                lang = r['lang']
                text = r['text']
                if lang in LATIN_LANGS:
                    c_ids, w_ids = extract_latin_features(text, latin_char_buckets, latin_word_buckets, max_chars)
                    stats['lat'][1] += 1
                    if not c_ids:
                        stats['lat'][0] += 1
                        continue
                    s = lc_f[c_ids].sum(axis=0) / np.sqrt(len(c_ids)) + l_bias
                    if w_ids:
                        s = s + lw_f[w_ids].sum(axis=0) / np.sqrt(len(w_ids))
                    if LATIN_LANGS[int(s.argmax())] != lang:
                        stats['lat'][0] += 1
                elif lang in CYR_LANGS:
                    c_ids, w_ids = extract_cyr_features(text, cyr_char_buckets, cyr_word_buckets, max_chars)
                    stats['cyr'][1] += 1
                    if not c_ids:
                        stats['cyr'][0] += 1
                        continue
                    logit = float(cc_f[c_ids].sum() / np.sqrt(len(c_ids))) + c_bias
                    if w_ids:
                        logit += float(cw_f[w_ids].sum() / np.sqrt(len(w_ids)))
                    pred = 'ru' if logit >= 0.0 else 'uk'
                    if pred != lang:
                        stats['cyr'][0] += 1
                elif lang in HAN_LANGS:
                    c_ids = extract_han_features(text, han_char_buckets, max_chars)
                    stats['han'][1] += 1
                    has_kana = any(is_kana(ord(ch)) for ch in text)
                    sub = 'han_kana' if has_kana else 'han_pure'
                    stats[sub][1] += 1
                    if not c_ids:
                        stats['han'][0] += 1
                        stats[sub][0] += 1
                        continue
                    logit = float(hc_f[c_ids].sum() / np.sqrt(len(c_ids))) + h_bias
                    pred = 'zh-Hans' if logit >= 0.0 else 'ja'
                    if pred != lang:
                        stats['han'][0] += 1
                        stats[sub][0] += 1
        results[split] = {k: (v[0], v[1]) for k, v in stats.items()}
        le, lt = stats['lat']
        ce, ct = stats['cyr']
        pe, pt = stats['han_pure']
        ke, kt = stats['han_kana']
        tot_e, tot_t = le + ce + pe, lt + ct + pt
        print(
            f'  {split:5s}: routed-total {tot_e:4d}/{tot_t:5d} ({tot_e / max(1, tot_t) * 100:.2f}%)'
            f' | lat {le:3d}/{lt:5d} ({le / max(1, lt) * 100:.2f}%)'
            f' | cyr {ce:3d}/{ct:4d} ({ce / max(1, ct) * 100:.2f}%)'
            f' | han-pure {pe:3d}/{pt:4d} ({pe / max(1, pt) * 100:.2f}%)'
            f' [info han-kana {ke:3d}/{kt:4d}]'
        )
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=str, default=None, help='.agents/out 目录路径')
    parser.add_argument('--out', type=str, default=str(REPO_ROOT / '.agents/out/language-v8/v8.bin'))
    parser.add_argument('--latin-char-buckets', type=int, default=16384)
    parser.add_argument('--latin-word-buckets', type=int, default=8192)
    parser.add_argument('--cyr-char-buckets', type=int, default=8192)
    parser.add_argument('--cyr-word-buckets', type=int, default=8192)
    parser.add_argument('--han-char-buckets', type=int, default=16384)
    parser.add_argument('--max-chars', type=int, default=MAX_CHARS)
    parser.add_argument('--max-kde-per-lang', type=int, default=35000, help='v3_kde 每语种确定性上限抽样（0=全量）')
    parser.add_argument('--ja-pure-han-weight', type=float, default=0.55, help='Han 专家中日语纯汉字样本总权重占比')
    parser.add_argument('--optim', choices=('adamw', 'sgd'), default='adamw')
    parser.add_argument('--weight-decay', type=float, default=3e-4)
    parser.add_argument('--bitset-word-k', type=int, default=4096)
    parser.add_argument('--bitset-trigram-k', type=int, default=3072)
    parser.add_argument('--bitset-frequent-k', type=int, default=64)
    parser.add_argument('--epochs', type=int, default=4)
    parser.add_argument('--seed', type=int, default=4701)
    args = parser.parse_args()

    t_start = time.time()
    data_root = resolve_data_root(args.data_root)
    print(f'开放数据根目录: {data_root}')

    for _, rel, digest in TRAIN_FILES:
        verify_sha256(data_root / rel, digest)

    rng = np.random.default_rng(args.seed)

    # 数据容器
    lat_c, lat_w, lat_y, lat_src = [], [], [], []
    cyr_c, cyr_w, cyr_y, cyr_src = [], [], [], []
    han_c, han_y, han_src, han_grp = [], [], [], []

    word_counts: dict[str, Counter[int]] = {l: Counter() for l in BITSET_LANGS}
    tri_counts: dict[str, Counter[int]] = {l: Counter() for l in ('en', 'fr', 'ru', 'uk')}

    kde_quota: Counter[str] = Counter()

    def process_row(src: str, lang: str, text: str) -> None:
        if lang in LATIN_LANGS:
            if not any(is_latin(ord(ch)) for ch in text):
                return
            c_ids, w_ids = extract_latin_features(text, args.latin_char_buckets, args.latin_word_buckets, args.max_chars)
            if not c_ids:
                return
            lat_c.append(np.array(c_ids, dtype=np.uint16))
            lat_w.append(np.array(w_ids, dtype=np.uint16))
            lat_y.append(LATIN_LANGS.index(lang))
            lat_src.append(src)
            if lang in word_counts:
                bw, bt = extract_bitset_ids(text, 'latin', max_chars=10000)
                word_counts[lang].update(bw)
                if lang in tri_counts:
                    tri_counts[lang].update(bt)
        elif lang in CYR_LANGS:
            if not any(is_cyrillic(ord(ch)) for ch in text):
                return
            c_ids, w_ids = extract_cyr_features(text, args.cyr_char_buckets, args.cyr_word_buckets, args.max_chars)
            if not c_ids:
                return
            cyr_c.append(np.array(c_ids, dtype=np.uint16))
            cyr_w.append(np.array(w_ids, dtype=np.uint16))
            cyr_y.append(CYR_LANGS.index(lang))
            cyr_src.append(src)
            if lang in word_counts:
                bw, bt = extract_bitset_ids(text, 'cyr', max_chars=10000)
                word_counts[lang].update(bw)
                if lang in tri_counts:
                    tri_counts[lang].update(bt)
        elif lang in HAN_LANGS:
            if not any(is_han(ord(ch)) for ch in text):
                return
            c_ids = extract_han_features(text, args.han_char_buckets, args.max_chars)
            if not c_ids:
                return
            han_c.append(np.array(c_ids, dtype=np.uint16))
            han_y.append(HAN_LANGS.index(lang))
            han_src.append(src)
            if lang == 'ja':
                has_kana = any(is_kana(ord(ch)) for ch in text)
                han_grp.append('ja:kana' if has_kana else 'ja:pure')
            else:
                han_grp.append(f'zh:{src}')

    print('读取并提取开放训练语料特征...', flush=True)
    for src, rel, _ in TRAIN_FILES:
        t0 = time.time()
        used = 0
        if src == 'v3' and args.max_kde_per_lang > 0:
            # 确定性蓄水池：为 ja 优先保留全部 pure_han 样本！
            buckets_by_lang: dict[str, list[str]] = {}
            ja_pure: list[str] = []
            with open(data_root / rel, 'rb') as f:
                for line in f:
                    r = json.loads(line)
                    lang = r['lang']
                    if lang not in LATIN_LANGS and lang not in CYR_LANGS and lang not in HAN_LANGS:
                        continue
                    text = r['text']
                    if lang == 'ja' and any(is_han(ord(ch)) for ch in text) and not any(is_kana(ord(ch)) for ch in text):
                        ja_pure.append(text)
                    else:
                        buckets_by_lang.setdefault(lang, []).append(text)
            for lang in sorted(buckets_by_lang):
                items = buckets_by_lang[lang]
                if len(items) > args.max_kde_per_lang:
                    idx = rng.choice(len(items), size=args.max_kde_per_lang, replace=False)
                    idx.sort()
                    items = [items[i] for i in idx]
                for text in items:
                    process_row(src, lang, text)
                    used += 1
                    kde_quota[lang] += 1
            for text in ja_pure:
                process_row(src, 'ja', text)
                used += 1
                kde_quota['ja:pure'] += 1
        else:
            with open(data_root / rel, 'rb') as f:
                for line in f:
                    r = json.loads(line)
                    process_row(src, r['lang'], r['text'])
                    used += 1
        print(f'  {src}: {used} 行 ({time.time() - t0:.1f}s)', flush=True)

    print(f'样本数: Latin={len(lat_y)}, Cyrillic={len(cyr_y)}, Han={len(han_y)} (ja:pure={han_grp.count("ja:pure")}, ja:kana={han_grp.count("ja:kana")})', flush=True)

    # 1. Latin 6-way
    print(f'\n=== 训练 Latin 6-way 专家 ({args.optim}) ===', flush=True)
    lat_y_arr = np.array(lat_y, dtype=np.int32)
    lat_sw = build_balanced_weights(lat_src, lat_y_arr, len(LATIN_LANGS), {'v1': 0.45, 'v2': 0.25, 'v3': 0.30})
    if args.optim == 'sgd':
        lat_wc, lat_ww, lat_b = train_multiclass_sgd(
            lat_c, lat_w, lat_y_arr, lat_sw,
            num_classes=len(LATIN_LANGS),
            char_buckets=args.latin_char_buckets,
            word_buckets=args.latin_word_buckets,
            epochs=args.epochs,
            batch_size=512,
            lr=1.5,
            weight_decay=args.weight_decay,
            seed=args.seed,
            name='latin',
        )
    else:
        lat_wc, lat_ww, lat_b = train_multiclass_adamw(
            lat_c, lat_w, lat_y_arr, lat_sw,
            num_classes=len(LATIN_LANGS),
            char_buckets=args.latin_char_buckets,
            word_buckets=args.latin_word_buckets,
            epochs=args.epochs,
            batch_size=1024,
            lr=0.04,
            weight_decay=3e-4,
            seed=args.seed,
            name='latin',
        )

    # 2. Cyrillic 2-way
    print(f'\n=== 训练 Cyrillic 2-way 专家 (ru vs uk, {args.optim}) ===', flush=True)
    cyr_y_arr = np.array(cyr_y, dtype=np.int32)
    cyr_sw = build_balanced_weights(cyr_src, cyr_y_arr, len(CYR_LANGS), {'v1': 0.45, 'v2': 0.25, 'v3': 0.30})
    if args.optim == 'sgd':
        cyr_wc, cyr_ww, cyr_b = train_binary_sgd(
            cyr_c, cyr_w, cyr_y_arr, cyr_sw,
            char_buckets=args.cyr_char_buckets,
            word_buckets=args.cyr_word_buckets,
            epochs=args.epochs,
            batch_size=512,
            lr=1.5,
            weight_decay=args.weight_decay,
            seed=args.seed + 1,
            name='cyr',
        )
    else:
        cyr_wc, cyr_ww, cyr_b = train_binary_adamw(
            cyr_c, cyr_w, cyr_y_arr, cyr_sw,
            char_buckets=args.cyr_char_buckets,
            word_buckets=args.cyr_word_buckets,
            epochs=args.epochs,
            batch_size=1024,
            lr=0.05,
            weight_decay=3e-4,
            seed=args.seed + 1,
            name='cyr',
        )
    assert cyr_ww is not None

    # 3. Han 2-way
    print(f'\n=== 训练 Han 2-way 专家 (zh-Hans vs ja, {args.optim}) ===', flush=True)
    han_y_arr = np.array(han_y, dtype=np.int32)
    pw = float(args.ja_pure_han_weight)
    han_sw = build_balanced_weights(
        han_src, han_y_arr, len(HAN_LANGS),
        {'zh:v1': 0.45, 'zh:v2': 0.25, 'zh:v3': 0.30, 'ja:pure': pw, 'ja:kana': 1.0 - pw},
        extra_group=han_grp,
    )
    if args.optim == 'sgd':
        han_wc, _, han_b = train_binary_sgd(
            han_c, None, han_y_arr, han_sw,
            char_buckets=args.han_char_buckets,
            word_buckets=0,
            epochs=args.epochs,
            batch_size=512,
            lr=1.5,
            weight_decay=args.weight_decay,
            seed=args.seed + 2,
            name='han',
        )
    else:
        han_wc, _, han_b = train_binary_adamw(
            han_c, None, han_y_arr, han_sw,
            char_buckets=args.han_char_buckets,
            word_buckets=0,
            epochs=args.epochs,
            batch_size=1024,
            lr=0.05,
            weight_decay=3e-4,
            seed=args.seed + 2,
            name='han',
        )

    # 量化
    print('\n=== 分位数裁剪 int8 量化 ===')
    lc_q, lc_scales = quantize_table(lat_wc, 'latinChar', LATIN_LANGS)
    lw_q, lw_scales = quantize_table(lat_ww, 'latinWord', LATIN_LANGS)
    cc_q, cc_scales = quantize_table(cyr_wc, 'cyrChar', ('ru-uk',))
    cw_q, cw_scales = quantize_table(cyr_ww, 'cyrWord', ('ru-uk',))
    hc_q, hc_scales = quantize_table(han_wc, 'hanChar', ('zh-ja',))
    print(f'  [bias] latin={np.round(lat_b, 4).tolist()} cyr={cyr_b:+.4f} han={han_b:+.4f}')

    # 打包位图词表：对齐 decision/rules.mjs 与 engine/bitset-vocab.mjs（en/fr/ru 各 word + trigram + frequent，精确 9 张）
    bitset_specs: list[tuple[str, int, bytes]] = []
    for lang in ('en', 'fr', 'ru'):
        bitset_specs.append((lang, BITSET_KIND_WORD, pack_bitset(word_counts[lang], args.bitset_word_k)))
        bitset_specs.append((lang, BITSET_KIND_TRIGRAM, pack_bitset(tri_counts[lang], args.bitset_trigram_k)))
        bitset_specs.append((lang, BITSET_KIND_FREQUENT, pack_bitset(word_counts[lang], args.bitset_frequent_k)))
    bytes_used = (
        HEADER_SIZE
        + lc_q.nbytes + lw_q.nbytes + cc_q.nbytes + cw_q.nbytes + hc_q.nbytes
        + len(bitset_specs) * (BITSET_BYTES + 4)
    )
    if bytes_used > MAX_BYTES:
        raise ValueError(f'含位图后超出 256 KiB 上限: {bytes_used} > {MAX_BYTES}')

    # 组装二进制（4 字节对齐）
    offset = HEADER_SIZE
    lat_char_off = offset; offset += lc_q.nbytes
    lat_word_off = offset; offset += lw_q.nbytes
    cyr_char_off = offset; offset += cc_q.nbytes
    cyr_word_off = offset; offset += cw_q.nbytes
    han_char_off = offset; offset += hc_q.nbytes
    bitset_off = offset; offset += len(bitset_specs) * BITSET_BYTES
    bitset_meta_off = offset; offset += len(bitset_specs) * 4

    total_bytes = offset
    if total_bytes > MAX_BYTES:
        raise ValueError(f'权重包超出 256 KiB 上限: {total_bytes} > {MAX_BYTES}')

    header = pack_header(
        total_bytes=total_bytes,
        latin_char_buckets=args.latin_char_buckets,
        latin_char_offset=lat_char_off,
        latin_word_buckets=args.latin_word_buckets,
        latin_word_offset=lat_word_off,
        cyr_char_buckets=args.cyr_char_buckets,
        cyr_char_offset=cyr_char_off,
        cyr_word_buckets=args.cyr_word_buckets,
        cyr_word_offset=cyr_word_off,
        han_char_buckets=args.han_char_buckets,
        han_char_offset=han_char_off,
        bitset_count=len(bitset_specs),
        bitset_offset=bitset_off,
        bitset_meta_offset=bitset_meta_off,
        latin_char_scales=lc_scales,
        latin_word_scales=lw_scales,
        latin_bias=lat_b.tolist(),
        cyr_char_scale=cc_scales[0],
        cyr_word_scale=cw_scales[0],
        cyr_bias=cyr_b,
        han_char_scale=hc_scales[0],
        han_bias=han_b,
        max_chars=args.max_chars,
    )

    meta = bytearray()
    bit_payload = bytearray()
    for lang, kind, raw in bitset_specs:
        bit_payload.extend(raw)
        meta.extend(struct.pack('<BBH', BITSET_LANGS.index(lang), kind, 0))

    blob = (
        header
        + lc_q.tobytes()
        + lw_q.tobytes()
        + cc_q.tobytes()
        + cw_q.tobytes()
        + hc_q.tobytes()
        + bytes(bit_payload)
        + bytes(meta)
    )
    assert len(blob) == total_bytes

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(blob)
    digest = sha256(blob).hexdigest()
    print(f'\n=== 写出权重包 ===')
    print(f'  path: {out_path}')
    print(f'  size: {total_bytes} B ({total_bytes / 1024:.2f} KiB) / 256.00 KiB ({len(bitset_specs)} bitsets)')
    kind_name = {0: 'word', 1: 'tri', 2: 'freq'}
    print(f'  bitsets: {[(l, kind_name[k]) for l, k, _ in bitset_specs]}')
    print(f'  sha256: {digest}')

    # 验证开发集原始错误率
    evaluate_quantized_on_dev(
        data_root,
        lc_q, lc_scales,
        lw_q, lw_scales,
        lat_b,
        cc_q, cc_scales[0],
        cw_q, cw_scales[0],
        cyr_b,
        hc_q, hc_scales[0],
        han_b,
        args.latin_char_buckets,
        args.latin_word_buckets,
        args.cyr_char_buckets,
        args.cyr_word_buckets,
        args.han_char_buckets,
        args.max_chars,
    )
    print(f'\n总耗时: {time.time() - t_start:.1f}s')


if __name__ == '__main__':
    main()
