# scripts/language-v8

字系拆分 MoE + 单趟零分配高速引擎 + 分字系概率校准决策管线（总权重 `<= 256 KiB`）。

## 目录结构

```
scripts/language-v8/
├── contract.mjs           # 跨模块共享常量（BTV8 Header / FNV-1a / 专家语言表 / 位图枚举）
├── pipeline.mjs           # 端到端推理与决策管线，暴露 { predict, identify }（兼容 evaluate.mjs）
├── pipeline.test.mjs      # 端到端集成测试（v1 320 回归 100% + 7 大根因验证）
├── benchmark.mjs          # 开放集校准与全量对比基准（B0 / v1 / v2 / v8，严禁触碰 sealed/）
├── RESULTS.md             # 开放集端到端实测数据与对比分析
├── train/                 # 字系拆分 MoE 训练与分位数裁剪 int8 量化管线（产出 .agents/out/language-v8/v8.bin）
│   ├── features.py / features.mjs
│   ├── train.py
│   └── train.test.mjs
├── engine/                # 单趟零分配 UTF-16 扫描、SWAR 打分、65536-bit 位图词表与缓存边界切分
│   ├── hash.mjs / tables.mjs / scanner.mjs / scorer.mjs / bitset-vocab.mjs / boundaries.mjs
│   └── engine.test.mjs
└── decision/              # 7 大根因决策纯函数与分字系温度/门槛校准
    ├── rules.mjs / calibrate.mjs / calibrated.json
    └── decision.test.mjs
```

## 快速复现（仅使用开放数据）

```bash
# 1. 训练权重包（产出 .agents/out/language-v8/v8.bin，254,244 B = 248.29 KiB <= 256 KiB）
python3 scripts/language-v8/train/train.py --out .agents/out/language-v8/v8.bin

# 2. 运行全部单元测试（训练 / 引擎 / 决策 / 端到端集成）
node --test \
  scripts/language-v8/train/train.test.mjs \
  scripts/language-v8/engine/engine.test.mjs \
  scripts/language-v8/decision/decision.test.mjs \
  scripts/language-v8/pipeline.test.mjs

# 3. 在开放集上校准并跑全量对比 Benchmark（B0 / v1 / v2 / v8）
node scripts/language-v8/benchmark.mjs --calibrate
```
