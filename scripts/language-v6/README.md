# 跨来源复核 H、I

[原始 v2](../language/v2/RESULTS.md) · [B、C](../language-v3/RESULTS.md) · [D、E](../language-v4/RESULTS.md) · [F、G](../language-v5/RESULTS.md) · [开放语料抽查](../language-audit/README.md)

## 开封前约定

F 未达到逐来源标准。开放集抽查发现，项目代码和段落可见语言存在冲突。历史分区仍用原始代码计分，不调整任何样本、分母或门槛。为确认在新来源上的实际送译行为，同时保留项目和段落两个口径。只读一次新输入，两个口径在同一次封存评测内给出，不能根据较有利的结果择一发布。

- 沿用相同五组验收。每组漏译次数 × 200 < 应译数，有同语分母时多送次数 × 100 < 同语数。多送与范围外不高于相同输入的 B0，NN 路由 ≤ 10%，热态 p99 < 1 ms，推断权重及词表 ≤ 256 KiB。固定回归 320/320。flat 只作诊断。
- 无语言提示，不提供页面语言、邻段、项目代码、网址、文章标识或来源。沿用 v2 原文设置、偏好生成与节点捕获，种子 5501–5505、5601–5605。按原采样方式每批 4000 对混排。在相同正文上比较 B0、v1、v2、C 和冻结候选。上下文仅作开放实验，不计入这些门槛。
- 先在开放输入选型，再提交独立冻结记录，最后一次性评分。若前一轮达标，下一批需同一候选原样确认。若前轮未通过，只能用原有汇总定位差距，开放开发改进后再冻结。保留失败轮，不合并通过的组。连续两轮同一配置通过才可确认。
- 原项目口径仍需逐来源通过。独立的原文判读只评估标签可靠性与真实送译风险，不能覆盖项目口径失败。两个口径分开列出分母和结果。不得把不同来源的例子合并以降低错误率。

## 语料

| 组 | H | I |
|---|---|---|
| 软件界面 | [GNOME Control Center 51.1](https://deb.debian.org/debian/pool/main/g/gnome-control-center/) | [GNOME Builder 50.0](https://deb.debian.org/debian/pool/main/g/gnome-builder/) |
| 正文 | [OPUS Global Voices v2018q4](https://opus.nlpl.eu/datasets/GlobalVoices) 偶数组 | 同一版本的奇数组 |
| 已知百科 | [Wikimedia 20231101](https://huggingface.co/datasets/wikimedia/wikipedia) 偏移 7 | 同一版本偏移 8 |
| 未见项目 | 与 F 相同的项目池，其他文章 | 与 G 相同的项目池，其他文章 |

按先前规则解析 gettext、规范化和隔离整组。Global Voices 用对应英文文档路径 SHA-256 的末位分组，按英文原句绑定翻译，覆盖英语、德语、法语、西语、意语、葡语、俄语、日语、韩语和简体中文。该版本无乌克兰语对齐，保留全部六个目标语，软件界面和已知百科仍覆盖原语种集。每种语言保留按原句摘要顺序的前 1000 条。致谢 [Global Voices 贡献者](https://globalvoices.org/about/)、CASMACAT 和 OPUS。原文不入库。

百科保留 140–500 字符、每篇文章最小摘要的原自然段，含引文和外文书名。按 v4 的文章标识，禁止文章和规范化原文与历史或其他分区重复。已知语种按每种 240 段，未见项目每种 32 段的上限确定标注规模，按去重后的段落摘要排序，数量不足保留全部。未见项目从固定偏移 7 开始，必要时顺序延伸到下个行组，不重复行组。项目在不同批次独立，未进入训练和开发。

## 段落判读

只在新输入评分前进行。两名隔离的 Coding Agent 分别阅读打乱后、不带项目、批次或模型输出的全部百科段落。无语言检测工具、外部查询或推断结果。判读当前文字的主要自然语言，专名不能压过完整语法。无法判定或多语并重时标记不明确，不猜项目代码。两方对 11 种已知语种中同一种达成一致，才赋予该语言。两方均识别为其他语言时保留为非目标语。意见不一致、混合或证据不足时保留项目标签并报告数量。不看盲测结果修改标签。所有原文保留。

项目和段落口径保留相同的来源分组。段落口径按单独确认的语言和相同偏好生成器独立构造。两组口径保留各自全部样本。项目口径与原文口径逐来源分别判分，不相互抵消。评分前锁定两个标签摘要、来源分区和代码。单段与混排均不把真值传入检测器。

## 可复建输入

先准备至 [F、G](../language-v5/README.md) 的原件。需 GNU gettext、PyArrow。浏览或使用语料请遵守各[原包](sources.json)条款。只提交分区摘要，不提交原文和下载缓存。

```sh
agent-python -B scripts/language-v6/passages.py --fetch
agent-python -B scripts/language-v6/samples.py --fetch
agent-python -B -m unittest discover -s scripts/language-v6 -v
```

再次运行省略 `--fetch`。如记录已存在，要求逐字节一致。百科在 [articles.json](articles.json) 记录四组分区与两个匿名顺序。其他组见 [samples.json](samples.json)。Global Voices 共 33,961 个英文文档标识。三份原包的 XML 在最后一个完整文档后缺少根闭合标签，只补该结尾。逐个文档核对对齐条数和双侧空分隔行。对所有组同时检查历史排重、跨批次排重与语种覆盖。

| 分区 | 界面 | 正文 | 已知百科 | 未见项目 | DOM |
|---|---:|---:|---:|---:|---:|
| H | 11,405 | 10,000 | 2,640 | 2,561 | 4,000 |
| I | 9,197 | 10,000 | 2,640 | 2,592 | 4,000 |

两份匿名输入各含同样的 10,433 个段落，每条只有从 1 开始的编号与原文。顺序由独立前缀和正文去重键的摘要决定，不向判读者提供编号对照。

### 判读合并

两侧每 50 条一行，最后 33 条。每项使用 `en fr de es it pt ru uk ja ko zh-Hans other mixed unclear` 之一。现代标准中文不分简繁。纯专名且证据不足用 unclear，多语并重用 mixed。仅使用 `labels-a.txt`、`labels-b.txt` 的标签顺序，与匿名输入分别对应。两方一致判为 other 的原已知语种记作 und，原未见项目保留其非目标语标识。分歧、mixed 与 unclear 不改变原始标签。程序不载入任何推断模块。

```sh
agent-python -B scripts/language-v6/judgments.py
```

核查原始条数、两种匿名顺序和摘要后，按相同标识合并，不删除、不换组。四组判读稿保存在本地 `.agents/out/language-v6/sealed/passages/`，汇总分歧与修改量另存 judgments.json。

## 开放集探索

### 书目和正文

在 G 的 `connective` 基础上，先保持分段和强制原文列表不变，只在自动模式复核整个长段。最初对英、法、俄使用统一的 38 项线性校准，包含字符分差、覆盖率、小写词、专名占比和出版标记。用 v2、v3、v4 开放百科拟合，v5 开放集复核。较激进的校准在长段自动轮换的未见项目少漏 190 条，代价是已知百科多送 26 条。放弃该路线，未加入推断包。

`structure` 在俄语同语跳过时检查出版年份与双斜线、页码、印刷分隔符和标准编号的组合。排除不换行空格和有叙述词的场景。`typography` 反向复核俄语正文，要求西里尔字母、字符分差和本地排版共同支持，保留外文编号的拒判。复用原权重。用规则涉及的唯一目标语作配对初筛，保留全量六目标轮换作正式选型。

```sh
mise exec -- pnpm exec node scripts/language-v6/compare.mjs ru connective structure typography
```

相对 G，固定偏好下 v2 开放未见组漏译从 7 降至 6，v5 的同类组从 83 降至 81，v3 扩展未见组从 30 降至 29。自动原文、俄语目标时，v2 开放、v3 扩展、v4 补充、v5 补充未见组分别少漏 13、26、4、38 条。反向复核让 v4 和 v5 补充已知组各少多送 1 条。两项未增加这些开放组的错误。

### 专名密集的引文

独立的 Coding Agent 对开放未见语言按语种分组验证。只凭作者缩写和大写词占比超过 75% 回退，会修复 4 个固定偏好错误，同时新增 1 个已知语种同语多送。放宽条件时同语多送增加 3 条。选用更窄的 `authors`，自动原文下，原本将跳过整个语义单元且小写普通词缺少相应英法语法证据时才回退。显式来源、语言提示和局部区间不变。

```sh
mise exec -- pnpm exec node scripts/language-v6/compare.mjs en,fr typography authors
```

相对 typography，固定偏好 v5 未见项目少漏 1 条。分别以英语和法语为目标，v2、v3、v4、v5 四个未见组少漏 2、1、2、19 条，v4、v5 补充已知组少漏 1、3 条。未新增同语多送或范围外送译。

## 选型和一次性评分

`select`、`verify`、`final` 均核查已提交的判读摘要、上轮结果、模型、代码和 v1–v5 基线。在 v5 开放组及六目标轮换上选型，先检查回归和资源，再按最差组排序。保留相同的 UI、正文分数，两组百科由各自标签调用同一个偏好生成器。同一段被改判后，偏好抽样的随机序列可能变化，混排也会重新配对。只在同一口径同一输入的模型间比较修复和退化。

```sh
mise exec -- pnpm exec node --test scripts/language-v6/*.test.mjs
mise exec -- pnpm exec node scripts/language-v6/experiment.mjs select h
mise exec -- pnpm exec node scripts/language-v6/experiment.mjs verify h
mise exec -- pnpm exec node scripts/language-v6/check-chrome.mjs h
```

提交冻结记录后才能运行一次 `mise exec -- pnpm exec node scripts/language-v6/experiment.mjs final h`。在同一次排他锁内分别生成 `reports` 和 `passages`，两者均须通过，不重复计入共用组。归档结果后才允许选择 I。已有冻结文件用 `verify` 在对应提交重放，禁止移除原有锁或再次运行 `final`。
