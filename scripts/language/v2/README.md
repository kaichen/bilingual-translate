# 语言判断 v2 实验协议

保留 [v1 冻结模型](../selection.json) 和[原报告](../RESULTS.md)。评测网页正文送译决策。扩展运行时和默认配置保持不变。B0 为原扩展判断，v1 为 `blend-2-0`。所有模型在本地运行。

## 通过条件

- 主要目标为**各来源分别漏译低于 0.5%**。界面、正文、百科、未见语言和保留 DOM 的混排分别计分，按应译片段数作分母。任意一个未达标都报告。另列移除边界的对照，不能混入有边界结果。
- 保留 [v1 计分](../evaluate.mjs) 逻辑。应译片段有一个字母没送即漏译，目标语和来源列表外片段有一个字母送出即记错。单独报告同语多送和列表外送译，对比 B0 和 v1。全送不能作为解决方案。
- 在开发集优先选各来源漏译达标、同语和范围外送译均不高于 B0 的方案。多个达标方案先比较各来源整例正确率的算术平均，同分取漏译少、网络调用少、权重小的方案。另查 v1 固定回归和开发集，避免丢失原有能力。
- 上线标准另含各来源同语多送低于 1%、范围外送译不增、NN 路由不超过 10%、附加权重不超过 256 KiB、热态 p99 低于 1 ms。未满足时只交付实验。
- 只用开放样本选规则、阈值和模型。每轮先提交冻结的代码、配置、权重摘要和开发集结果，再用一批未评分的数据评测。未达标就保留记录并换新一批。已评分批次不再用于选择或验收新方案，禁止逐句特判。

## 数据

按 [v1 步骤](../README.md) 准备六个分区和模型。v2 额外需要 GNU gettext 的 `msgfmt`。首次下载约 145 MiB。后续可省略 `--fetch`。

```sh
agent-python -B scripts/language/v2/corpus.py --fetch
agent-python -B -m unittest discover -s scripts/language/v2 -v
```

| 来源 | 开发 | 盲测 A | 盲测 B | 盲测 C |
|---|---:|---:|---:|---:|
| 界面 | 8,763 | 14,984 | 15,935 | 14,638 |
| 正文 | 19,674 | 13,241 | 12,286 | 13,867 |
| 百科 | 4,349 | 1,472 | 1,418 | 1,454 |
| 未见语言 | 6,120 | 6,383 | 6,840 | 7,440 |

- 界面开发集来自 [GTK 4.16.13](https://download.gnome.org/sources/gtk/4.16/)，留出集来自 [VLC 3.0.21](https://download.videolan.org/pub/videolan/vlc/3.0.21/)。使用两者的 gettext 消息目录。丢弃模糊和作废消息、格式占位、模板及跨语种同形歧义。英文和所有译文按规范化英文原句成组。
- 正文使用 [Conneau 等人的 XNLI 1.0](https://cims.nyu.edu/~sbowman/xnli/) 的 dev 和 test。取 v1 语种中有交集的中、英、法、俄、德、西六种。按 promptID 隔离前提、假设及各语种译文。
- 百科和未见语言来自 [Martin Thoma 的 WiLI-2018](https://zenodo.org/records/841984) 的[作者分片](https://huggingface.co/datasets/MartinThoma/wili_2018/tree/12c3a519f58673e4051a5d9db51c1fcd94a94c75)。使用 train 分片做开发，test 分片做盲测。11 个已知语言按段落分组，其余 224 个代码按整个语言分配到互斥的开发、A、B、C 分区，每个代码最多 120 条。
- [源文件摘要](sources.json) 和[分区摘要](splits.json) 均固定。先做 NFKC、大小写折叠和去标点空白。整组排除与 v1 分区、自拟回归短句或其他分区重合的文本。四个自然来源均不传页面、局部或真实语言标签，复用 v1 的偏好生成器。原文仅保存在 Git 忽略的本地目录。

## 训练补充

原 v1 训练样本为 300,000 条。为减少界面短句误判，另取 [GIMP 2.10.38](https://download.gimp.org/gimp/v2.10/) 和 [Evolution 3.54.3](https://download.gnome.org/sources/evolution/3.54/) 的 gettext 消息。下载版本见 [training.json](training.json)。剔除和 v1、v2 所有分区重合的规范化文本和对应消息组，得到 8,291 组共 81,363 条。备料程序只用评测文本做排重。训练程序只读两个开放训练文件。

```sh
agent-python -B scripts/language/v2/extra.py --fetch
agent-python -B -m unittest discover -s scripts/language/v2 -v
```

## 限制

语种采用来源标签。WiLI 不提供可用于分组的完整百科页面 ID，按段落排除文本重合，不能排除语义近似改写。未知语言指模型训练标签之外的语言，部分与已知语言共用文字体系。评测不衡量译文质量或真实流量占比。
