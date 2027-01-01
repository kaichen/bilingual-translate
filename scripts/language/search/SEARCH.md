# Coding Agent 首轮搜索

本页记录开发阶段的实验。后续线性对照、动作路由、冻结版本及各来源指标见[最终结果](../RESULTS.md)。

训练仅读取 `open/train.jsonl`。开发评分使用固定种子 701 的 mono、mixed、固定回归及种子 702 的 stress。预测器只读 `input`。共完成 12 轮 dev 比较，期间合并了若干候选和消融。没有读取 sealed、raw，也没有用开发集或固定回归训练。全部评分使用真实 Node.js 进程。

统计 Code 对 2/3 字符 n-gram 做 4,096 桶散列及量化朴素贝叶斯。上下文是弱先验。小 NN 使用同一 UTF-16 特征的 1,024 桶、24 个隐藏单元。线性对照使用同样特征和样本但没有隐藏层。两个模型以 701 种子从每种语言 reservoir 抽样，合计 64,000 条、训练八轮。compact 是另一组 16,384 桶的量化嵌入 NN，具体训练与参数见 `scripts/language/train_compact.py`。所有生成的权重位于 `.agents/out/language-v1/`，不提交。

较强切分采用局部提示、通用句终标点和足够长的相邻子句，并保留中文句内拉丁人名/术语。`evidence` 在非拉丁文字足够多且拉丁词较少时，只从分类输入去掉拉丁词。返回区间仍覆盖原文。试过一个基于标题式前缀的清洗规则，但它过度贴合扰动形态，因此删除，不计入候选。

| 候选 | 正确 / 30,320 | 漏译 / 21,891 | 多送 / 13,179 | 范围外 / 5,322 | 相对 B0 修复 / 新增错误 | NN 路由 |
|---|---:|---:|---:|---:|---:|---:|
| B0 | 21,513 | 2,751 | 3,851 | 2,548 | — | 0 |
| `code`，原始切分 | 28,211 | 963 | 1,007 | 168 | 7,178 / 480 | 0 |
| `linear`，同小网络特征 | 28,498 | 689 | 1,048 | 89 | 8,002 / 1,017 | 0 |
| `nn-sentences` | 28,638 | 630 | 975 | 85 | 8,162 / 1,037 | 30,320 |
| `fixed`，拉丁文用小 NN | 29,427 | 358 | 482 | 58 | 8,429 / 515 | 16,518 |
| `sentences`，纯 Code、加强切分 | 29,542 | 318 | 418 | 46 | 8,495 / 466 | 0 |
| `code-script`，纯 Code、最终切分及术语证据 | 29,801 | 199 | 286 | 35 | 8,548 / 260 | 0 |
| `compact`，加强切分 | 29,967 | 150 | 175 | 29 | 8,655 / 201 | 30,320 |
| `compact-refined`，保留句内人名 | 29,974 | 146 | 172 | 29 | 8,659 / 198 | 30,320 |
| `compact-script`，质量优先 | 30,155 | 74 | 71 | 21 | 8,698 / 56 | 30,320 |
| `compact-script-1.9`，预算优先 | 30,072 | 104 | 118 | 26 | 8,659 / 100 | 3,002 |

质量优先实际前向 41,434 次，预算方案 3,071 次。路由率按调用过网络的输入例数计算，分别为 100% 和 9.90%。最终一次同进程评分 p99 分别为 62.667、58.708 微秒。质量方案漏译 0.338%、多送 0.539%。预算方案漏译 0.475%、多送 0.895%。三个错误数均低于 B0，且均达到 dev 上的两个百分比目标。预算阈值 1.8 得 30,065、路由 2,801 例。2.0 得 30,077 但路由 3,183 例，超过 10%。旧模型的低分差路由在多个阈值下低于纯 Code，本轮采用 compact。

质量方案权重 197,228 bytes，预算方案权重 242,284 bytes。本轮的 256 KiB 预算按权重计算。两个候选均未进入扩展包。四份权重的 SHA-256 如下。

- `search/code.bin` 的摘要为 `3a5aa724eb1016e3dccea742d6a81b015f74b525f80fd75ea7473d1b1c05b91d`
- `search/nn.bin` 的摘要为 `5728d7bab7a1dce187b9c004dd80c44d106f19a72063a2348630ec918bf23808`
- `search/linear.bin` 的摘要为 `0572f81d2bc363b5ea53840db97e9662d7b4c3c651b3ee6d5fbfac074e6d13f4`。重跑后摘要一致。
- `compact.bin` 的摘要为 `c62dde773ba51dc45aa3c75f15f3a22f9b2161dda86a021fdb077cbb67fc8b37`

准备好训练与开发分区后，可离线重放首轮候选。

```sh
agent-python -B scripts/language/search/train.py
OPENBLAS_NUM_THREADS=1 agent-python -B scripts/language/search/train_nn.py
OPENBLAS_NUM_THREADS=1 agent-python -B scripts/language/search/train_nn.py --linear
OPENBLAS_NUM_THREADS=1 agent-python -B scripts/language/train_compact.py
mise exec -- pnpm exec node --test scripts/language/search/search.test.mjs
mise exec -- pnpm --silent run language scripts/language/search/model.mjs code-script compact-script compact-script-1.9
```

## 限制

开发集用于选择阈值、切分和术语规则。相应百分比不是线上效果。本轮仅使用开发集。短词和混排边界存在歧义，去除拉丁词作为分类证据可能遮蔽真实混合语言。推理耗时为本机单线程热态采样。打包和浏览器开销不在其中。模型没有接入扩展默认路径。
