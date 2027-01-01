# 来源外验证 D、E

[B、C 独立结果](../language-v3/RESULTS.md) 未达标。保留 A、B、C 的协议、权重摘要和全部结果。它们不再用于评分或挑选候选。本阶段验证新数据上的可迁移性，不能改变前两轮结论。只做离线实验。

## 预注册

- 沿用 [v3 整数门槛](../language-v3/gates.mjs)。界面、正文、已知百科、未见语种和 DOM 混排各自要求漏译次数 × 200 < 应译数，同语多送次数 × 100 < 目标语数。无目标语时标为不适用。多送和范围外计数均不得高于同输入的 B0。每组 NN 路由 ≤ 10%，热态 p99 < 1 ms，推断权重与词表合计 ≤ 256 KiB。
- 沿用 [v2 偏好与真实节点采集](../language/v2/banks.mjs)。种子按原序列延续至 5101–5105、5201–5205。自动和显式原文配置均保留，目标和来源不得向推断提供段落真值。混排每轮 4,000 对。flat 只移除边界，单列诊断。禁止按来源、测试种子、样本顺序或混排两边的标签关系决定动作。
- 仅在开放数据选型，先满足 v3 五个主组的全部门槛及 320 条固定回归。以开放 GTK、两个 Qt 组、Kdenlive、LibreOffice 和 darktable 的多来源表现复核短句迁移。先减少未同时满足两项指标的来源数，再最小化最差相对超限程度（漏译率 / 0.5% 与多送率 / 1% 取大），同分按整例正确率等权均值、权重大小排序。开放补充诊断的退步一并记录。不得用盲测选择超参数。
- D、E 在评分前锁定输入摘要。每轮先提交预测逻辑、权重与开发结果摘要，独立重放后才一次性评分。对照 B0、v1、v2 和冻结 C 的 regional。D 达标则用同一候选确认 E。否则仅从汇总看差距，在开放集改进并重新冻结。不同轮次的成绩不拼接。只有相同方案连续通过两次不同批次才记为跨批确认。

## 数据边界

| 组 | D | E |
|---|---|---|
| 软件本地化 | [OBS Studio 32.2.2](https://deb.debian.org/debian/pool/main/o/obs-studio/) | [Inkscape 1.4.3](https://deb.debian.org/debian/pool/main/i/inkscape/) |
| 正文 | [FLORES-200](https://github.com/facebookresearch/flores/blob/main/flores200/README.md) dev | 同一版本 devtest，来源页面独立 |
| 百科 | [Wikimedia 20231101](https://huggingface.co/datasets/wikimedia/wikipedia) 已知 11 语种、独立未见语种 | 同快照不同文章，另一组未见语种 |

额外开放界面用 [darktable 5.4.1](https://deb.debian.org/debian/pool/main/d/darktable/)。所有归档、样本、缓存、临时程序和权重仅存放于忽略目录。软件文案按规范化英语原句组隔离。正文按原始页面 URL 分组，去掉锚点。过滤历史分区、训练材料及各新分区间的规范化重复文本，跨标签同文不计。不得基于预测难度、判断结果或原文语种的错误率过滤。

百科沿用 [WiLI 的最短段落长度](https://arxiv.org/abs/1801.07779) 和 v2 的上限，保留 140–500 个 Unicode 字符的自然段。每篇至多一段，用规范化文本摘要确定。各语种第一份分片，按语种摘要选择起始行组。已知语种分别用相邻的两个不同行组，每轮每种最多 1,000 篇。未见语种每种最多 120 篇，从起始行组依次取至满足配额或用尽。保留外文引用和小样本语种。使用 [ISO 639](https://www.loc.gov/standards/iso639-2/php/code_list-utf8.php) 归一化项目代码，去掉历史 WiLI、v1 和别名重叠。其余项目按代码摘要排序，交替归入 D、E。仅按语言代码和文件元数据划分，不查看文本或预测。记录实际样本量和分区校验值。

## 复建与隔离检查

按 v3 文档准备历史数据。用 `agent-python` 的 PyArrow、系统 curl、GNU msgfmt。运行根目录下的命令。新语料的下载与取样相互独立，脚本不导入模型。

```sh
agent-python -B scripts/language-v4/wiki.py --fetch
agent-python -B scripts/language-v4/prepare.py --fetch
agent-python -B -m unittest discover -s scripts/language-v4 -v
```

[来源版本与原件摘要](sources.json) · [分区摘要](splits.json)。百科只读所需的 Parquet 行组。固定项目列表已排除复合代码、简单英语、别名及与历史代码重叠的项目。按项目代码隔离，不能保证所有方言的语言学边界一致。只存储下载地址、抽样程序和最终分区摘要，归档与文本均不入库。语料归相应贡献者所有。

| 分区 | UI | 正文 | 已知百科 | 未见语种 |
|---|---:|---:|---:|---:|
| D | 10,593 | 2,541 | 8,749 | 3,113 |
| E | 66,763 | 11,088 | 8,653 | 3,009 |

两个 FLORES 分区各有 281 个页面，按 URL 去锚点后无交叉。D 有 205 个页面的部分文本出现在 v1，整页排除后保留 76 页。E 保留 280 页。两轮各有独立的 27 个未见语种项目。额外开放的 darktable 有 2,791 个消息组、23,404 条文案和 9 种语言。独立测试对照历史语料及其余新分区，校验所有规范化文本、原文组、文章组、语言代码和摘要。连续两次复建结果相同。

## 短标题的字形证据

`mise exec -- pnpm exec node scripts/language-v4/pack.mjs` 读取 C 的非拉丁权重与 v3 的中日通用词频。加 `--check` 复建校验。西里尔单字和双字区只存非零项，其余保持原值。直接在紧凑表上推断，全部 32,768 项与原表相同。仅压缩时，12 组开放输入共 270,894 个区间预测及前向次数与 C 一致。

对 U+4E00 至 U+9FFF，逐字累加其在所有词中的加权频次，按语种总量归一化。对数频率比超过 ±2 才产生方向证据，每字 2 位，共 5,248 字节。仅叠加到没有句末标点、至多 12 个汉字的中日短标题。比较偏移 4 和 6。加入后推断权重 258,228 字节。

| 开放来源 | 仅压缩 漏译/多送/范围外 | glyph4 | glyph6 |
|---|---:|---:|---:|
| GTK | 22/20/20 | 21/20/21 | 21/20/20 |
| SMPlayer、Qmmp | 33/31/23 | 32/29/23 | 32/29/23 |
| Shotcut | 16/27/27 | 15/23/28 | 15/23/27 |
| Kdenlive | 26/26/27 | 26/24/27 | 26/24/27 |
| LibreOffice | 251/352/247 | 246/332/246 | 247/331/246 |
| darktable | 71/71/68 | 66/67/67 | 66/67/67 |

正文、已知百科、未见语种、DOM、flat 和旧开发组的错误计数不变，固定回归 320/320。

## 品牌名与公式

`labels` 在原有字系判断缺乏证据、至少有两个本地字母时，去掉至多四个拉丁词再复核。冒号开头的短标签可带较长的产品名。只变更判断输入。原文和区间不变。`formulas` 额外保护大写点分标识符、罗马序号、句末快捷键和算式。仅在没有 DOM 区间和语言提示时应用。

以 glyph6 为对照，labels 将 LibreOffice 的漏译/多送/范围外从 247/331/246 降至 236/299/246，formulas 进一步降至 225/277/241。同语多送为 0.912%。两者在 darktable 均为 62/61/67，多送 1.294%。Kdenlive 从 26/24/27 变为 27/22/26。正文少 1 次漏译和 1 次范围外，固定回归 320/320。flat 多漏 3 次、少多送 3 次，整例正确数不变。

## 验证与计分

```sh
mise exec -- pnpm exec node --test scripts/language-v4/*.test.mjs
mise exec -- pnpm exec node scripts/language-v4/compare.mjs sparse glyph4 glyph6 labels formulas
mise exec -- pnpm exec node scripts/language-v4/experiment.mjs select d
mise exec -- pnpm exec node scripts/language-v4/experiment.mjs verify d
```

开放比较会重放主组、flat、旧开发集和五个补充界面。相同输入计算现有生产 B0、C 轮 regional 和所有选定的候选。首批五个候选的主组与固定回归均合格。六个界面组中，前三个候选分别有两组未过，后两个各有一组未过。按等权整例正确率，formulas 为 99.400%，labels 为 99.395%。

正式选型固定全部候选。先提交对应 `freeze-d.json`，再单独执行 `mise exec -- pnpm exec node scripts/language-v4/experiment.mjs final d`。评分前重放所有开发输入，核对之前的冻结结果，独占创建本地锁。汇总文件在 `.agents/out/language-v4/holdout-d.json`。完成核验后按原字节复制成 `result-d.json` 并提交。随后将参数换成 `e`。只能在对应冻结提交复建当时的选型记录，不得删除结果和锁或重放已评分输入。

## 短标题复核与偏好波动

`spacing` 只给八个汉字以内的非句子、非日期标题加排版偏置。字母、数字紧排及全角标点提供日语弱证据，拉丁字母和汉字间隔空格提供中文弱证据。`acronym` 允许词级强证据优先于缩写规则，标识符的词汇分差门槛为 3.5。`headings` 对自动来源的非英语多词标题将平局区间从 0.75 提到 1.25，避免品牌词主导判断。按片段独立决策。

| 开放界面 | headings 漏译 | 同语多送 | 范围外 | 四组偏好漏译超限次数 | 同语多送超限次数 |
|---|---:|---:|---:|---:|---:|
| GTK | 21/4898 | 21/2177 | 20 | 2 | 1 |
| 播放器 | 32/8228 | 26/3586 | 23 | 1 | 0 |
| Shotcut | 17/6304 | 21/3034 | 27 | 0 | 1 |
| Kdenlive | 27/10467 | 21/4584 | 26 | 0 | 0 |
| LibreOffice | 223/69144 | 270/30376 | 241 | 0 | 0 |
| darktable | 60/13497 | 47/4713 | 66 | 0 | 3 |

`mise exec -- pnpm exec node scripts/language-v4/sensitivity.mjs sparse formulas headings` 改变偏好种子，重复输入不进正式分母。六组固定偏好均过线。换偏好后，最高同语多送率在 GTK 从 1.570% 降到 1.211%，LibreOffice 从 1.159% 降到 0.891%，darktable 从 1.837% 降到 1.252%。相对 formulas，Shotcut 在多组偏好下最高多送率从 1.030% 升到 1.099%，旧开发组多漏 1 条，固定回归仍为 320/320。

对词表阈值、残差网络重训、双网络融合和基于三折训练预测的 13 个系数另做了对照。最后一种将 darktable 的漏译从 71 降至 65，却将 GTK 的同语多送从 20 提高到 25 次，未采用。

## 新快照的开放压力测试

为检查同域迁移，`agent-python -B scripts/language-v4/open_articles.py --fetch` 仅取历史开放的 51 个未见语种和 11 个已知语种。使用不同的已知语种行组，排除已有原文、D/E 文本标识和所有历史文章组，保留 8,559 条已知和 27,789 条其他语种。它们仅用于开放诊断，不替代五个正式组或两轮盲测。校验见 `test_partitions.py`。

`mise exec -- pnpm exec node scripts/language-v4/articles.mjs headings` 复现。固定种子 6301、6302。在已知语种上，B0 的漏译/多送/范围外为 33/69/5，headings 为 16/42/1。漏译 0.336%，同语多送 1.991%。在其他语种上，两者为 337/0/698 和 34/0/75，后者漏译 0.189%。没有同语分母。
