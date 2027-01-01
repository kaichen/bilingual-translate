# 跨来源确认协议

[原始 v2](../language/v2/RESULTS.md) · [B、C](../language-v3/RESULTS.md) · [D、E](../language-v4/RESULTS.md)

D 轮仍在已知百科、未见语种与有边界混排上超限。在 E 开封前预留 F、G 的独立来源，先定规则再取样。保留每批原始汇总，只能使用一次。不得查看逐例盲测结果或用盲测输入拟合参数。

## 验收

- 延续 v3 的逐来源严格门槛、v4 的开放主组与 320 条固定回归。每组漏译次数 × 200 < 应译数。若有目标语样本，多送次数 × 100 < 目标语数。每组多送、范围外不超过 B0，NN 路由 ≤ 10%，热态 p99 < 1 ms，全部推断权重与词表 ≤ 256 KiB。
- 沿用 v2 输入生成器和实际节点采集。F、G 的种子分别从 5301、5401 递增。界面、正文、已知百科、未见语种和 4,000 对 DOM 混排逐组验收。无边界 flat 另列。推断逐例无状态，仅用可见原文、语义边界与用户偏好，不用来源、采样规则或语言真值。
- 同一候选连续两轮全部通过才跨批确认。E 通过后，F 原样确认，若 F 也通过则 G 不再开封。前轮失败则只根据汇总识别差距，在开放数据调整后重新独立冻结。不得把预留组改作训练和开放诊断。每轮独立核对冻结摘要、提交、一次评分、核对配对差异再原样归档。
- 如需重新选型，固定 v4 的主组准入和六组界面达标数优先级。其后加测新开放百科和旧开放主组在不同目标语下的风险，先降低最坏相对超限，再比较整例正确率、模型体积。不开封之前写定计算方法与候选。

## 新分区

| 来源 | F | G |
|---|---|---|
| 界面 | [Gnumeric 1.12.57](https://deb.debian.org/debian/pool/main/g/gnumeric/) | [GnuCash 5.16](https://deb.debian.org/debian/pool/main/g/gnucash/) |
| 正文 | [NTREX-128](https://github.com/MicrosoftTranslator/NTREX) 新闻文档摘要偶数组 | 同版本的奇数组 |
| 已知百科 | [Wikimedia 20231101](https://huggingface.co/datasets/wikimedia/wikipedia) 行组偏移 3 | 同版本行组偏移 4 |
| 未见语种 | 未进入训练或开发的百科项目，按代码摘要排序隔项取偶 | 其余奇数项 |

新闻按 DOCUMENT_IDS 分组，原始英语与十种对应译文跟随整篇文档。使用标准单参考，去掉所有历史训练和验证分区的重复原文与同组译文。NTREX 使用 [CC BY-SA 4.0](https://github.com/MicrosoftTranslator/NTREX/blob/main/LICENSE.md)，致谢 [Federmann 等](https://github.com/MicrosoftTranslator/NTREX#citation) 和 [WMT 2019](https://aclanthology.org/W19-5301/)。软件使用源包中的正式 gettext 文案，跟随归一化的英语原文分组。

百科复用 v4 的文章选择及 140–500 字符规则。每个已知语种每批一个独立行组。未见项目从 WiLI 语言元数据与 Wikimedia 项目代码的交集中，去掉模型的 11 个语种、所有开放项目和 D/E 未见项目。沿用 v4 的 ISO 及别名映射。每语种从按代码摘要确定的行组起依次取至 120 篇或用尽。未见指训练与开发阶段未见。部分代码与历史一次性盲测重叠，原文独立，F 与 G 之间的未见项目完全隔离。

额外开放百科只取既有的 11 种已知语种及原来 51 个开放陌生项目。各取偏移 5、6 两个行组，保留旧行组以外的新文章。只作开发压力测试。各分区按原文和文章标识全局排重，不依赖推断性能。无标签改写，原文和模型均不入库。

## 复建和检查

先按 v4 文档复建旧分区与两组额外开放百科。需 PyArrow、curl、GNU msgfmt 和访问公共仓库的 GitHub CLI。沿用固定的 Wikimedia 版本与原件缓存，新增归档和分区位于忽略目录 `.agents/out/language-v5`。GitHub 文件固定版本 `468c6b69c7f6a75d31d4743d9daba2af566cc18d`。[来源与摘要](sources.json) · [分区记录](splits.json)

```sh
agent-python -B scripts/language-v5/corpora.py --fetch
agent-python -B scripts/language-v5/corpora.py
agent-python -B -m unittest discover -s scripts/language-v5 -v
```

| 分区 | 界面 | 正文 | 已知百科 | 未见语种 |
|---|---:|---:|---:|---:|
| F | 15,383 | 11,104 | 8,393 | 9,673 |
| G | 37,153 | 9,348 | 8,081 | 9,564 |
| 开放 | — | — | 17,312 | 49,182 |

NTREX 的 123 个文档按文档编号 SHA-256 的最低位分为 63、60 篇，排重后保留 61、56 篇。每个封存分区各含 81 个独立的未见语种。开放的已知和其他项目沿用原 11 和 51 个语种，额外诊断固定种子 6401、6402。两次构造的 10 份摘要一致。独立检查覆盖每条原文的规范化标识、来源组与历史分区、盲测组、开放组的隔离。

### 偏好轮换的排序

沿用 [v4 准入](../language-v4/rank.mjs)。先保证开放五组和固定回归全部合格，再比较六组界面中未同时满足两项准确性门槛的组数。

对 GTK、正文、历史已知和未见百科、新开放已知和未见百科这六个单段来源，逐例切换六个目标语，开启自动原文。每个来源单独计算漏译次数 × 200 / 应译数，以及有同语分母时的多送次数 × 100 / 同语数。与六个界面的同样比值一起取最大值，优先较小者。再比较五个主组、额外五个界面和六个轮换组的整例正确率等权均值，最后选较小的权重。完全同分按候选登记顺序。DOM 保留真实采集边界与原偏好，flat 和历史开发集不进入均值。轮换只用于开放选型，不修改一次性测评的原始偏好或分母。

### 选型与确认命令

E 的三项通过、两项超限。其代码和权重从 `33787a4` 原样复核，结果摘要固定在 `19ebb22`。本轮必须改进后独立验证。只变更候选名称无法开封。F 通过后，G 的选型源文件、配置、权重和所有开放计数必须相同。新的封存记录和汇总不计入源文件摘要。

```sh
mise exec -- pnpm exec node --test scripts/language-v5/*.test.mjs
mise exec -- pnpm exec node scripts/language-v5/experiment.mjs select f
mise exec -- pnpm exec node scripts/language-v5/experiment.mjs verify f
mise exec -- pnpm exec node scripts/language-v5/check-chrome.mjs f
# 复核并提交冻结记录后，只能执行一次
mise exec -- pnpm exec node scripts/language-v5/experiment.mjs final f
```

G 同理。每个命令独占性能测试环境。只把汇总文件原样复制为 `result-f.json`、`result-g.json`。保留本地锁。不得在已有结果的批次执行 final。

### 轮换对照

E 方案 imprints 在六组自动模式上的原始计数如下。分母分别为六种偏好下累计的应译数和同语数。轮换同一篇原文产生相关样本，不能用轮换量代替独立样本量。

| 开放来源 | 漏译 | 同语多送 |
|---|---:|---:|
| GTK | 234/47743 | 49/4835 |
| 正文 | 36/104928 | 27/13116 |
| 已知百科 | 30/23600 | 34/2494 |
| 未见语种 | 120/36720 | — |
| 新开放已知 | 80/95249 | 148/8623 |
| 新开放未见 | 889/295092 | — |
