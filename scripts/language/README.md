# 语言判断实验

对照基线为 `676601c` 的网页正文语言判断。实验独立于扩展构建，所有命令在仓库根目录执行。原文和生成的训练文件只保留在 Git 忽略的 `.agents/out/language-v1/`。无需翻译服务、账号或浏览记录。

## 1. 语料

使用 Python 3.12、PyArrow 27 和 curl。以下命令使用已具备依赖的 `agent-python`，也可换成安装了该版本 PyArrow 的 Python。首次准备约需下载 115 MB。后续离线运行去掉 `--fetch`。

```sh
agent-python -B scripts/language/corpus.py --fetch
agent-python -B -m unittest discover -s scripts/language -v
```

[sources.json](sources.json) 固定下载版本与每个原文件的 SHA-256。[splits.json](splits.json) 冻结处理后的样本数和摘要。每行 JSON 包含来源 ID、语言、文本和分组 ID。训练程序仅可使用 `open/train.jsonl`。开发评分用 `open/dev.jsonl`。冻结方案后才用 `sealed` 下的三个分区评分。

| 分区 | 条数 | 来源和用途 |
|---|---:|---|
| train | 300,000 | 多语训练 |
| dev | 10,000 | 在开发集选择规则、超参数与路由 |
| blind | 10,000 | 同来源、不同翻译组的最终测试 |
| ui | 23,763 | 未参与开发的 MediaWiki 界面文字 |
| page | 17,692 | 未参与开发的 Tessera 带语言标签的网页片段 |

- [Tatoeba 贡献者](https://tatoeba.org/en/downloads) 的公开句子，通过 [Sentence Transformers 平行语料](https://huggingface.co/datasets/sentence-transformers/parallel-sentences-tatoeba/tree/cec1343ab5a7a8befe99af4a2d0ca847b6c84743) 取得英语与其他十种语言的已对齐文本。原库采用 CC BY 2.0 FR，另有 CC0 子集。此处未按 CC0 筛选。ID 记录文件语言、从零开始的行号和本句语言。留存来源供追溯，不在此仓库再分发原文。
- [MediaWiki 1.44.0 核心界面消息](https://gerrit.wikimedia.org/r/plugins/gitiles/mediawiki/core/+/858ee255edbe0da2ff8152df403cac2dba2c9948/languages/i18n/) 来自各语言贡献者，核心软件使用 [GPL-2.0-or-later](https://www.mediawiki.org/wiki/Copyright)。去掉模板、标记和插值，按消息键分组。
- [NagaYu/Tessera](https://huggingface.co/datasets/NagaYu/tessera-mixed-pages) 的 test 分片来自 UDHR 和 FLORES-200 构造的合成网页，CC BY-SA 4.0。按文档分组，只取语言唯一且属于这 11 种语言的片段。使用片段的原始文字，不把模板或语言标签传给检测器。页面片段以拉丁文字为主，须单独报告。

将文本做 NFKC、casefold 并移除标点、空白等非字母数字分隔符。保留 3–500 字符、含字母且不含 URL 协议标记的样本。外部集和[自拟回归短句](phrases.json)优先保留。所有已知英译对按规范化文本作传递合并，整组排除外部重合，丢弃相同文本的多语冲突记录。按组摘要的首 32 位对 10 取余，0 为盲测、1 为开发，其余为训练，再按语言分层抽样。配置支持中、英、日、韩、法、俄。德、西、意、葡、乌作为其他语种对照。

## 2. 动态生成

```sh
mise exec -- pnpm exec node --test scripts/language/generator.test.mjs
mise exec -- pnpm exec node scripts/language/generator.mjs dev mixed 10000 701
mise exec -- pnpm exec node scripts/language/generator.mjs train mixed 500000 701 | shasum -a 256
```

命令行依次接受分区（train 或 dev）、套件、数量和整数种子，逐行输出 JSON。默认种子 701。固定回归用同一个种子，探索错误时可换种子。切分后才做变换，禁止用开发或留出样本反向训练。训练分区 50 万条混排的输出摘要为 `b0f187e30dd395d663e602f9e966e670b04118fdd62f735b25638a5b89224411`。这是按需生成的样本池，具体模型用了多少另行记录。

- `mono` 保留单条文本。首轮遍历打乱后的全分区，独立变化目标语、原文范围、页面语言和局部声明，覆盖缺失和错误声明。
- `mixed` 组合不同语言、不同翻译组的两句，随机交换顺序、分隔符和局部语言声明。`stress` 给单句加入标点、Emoji、版本号或技术术语，预期动作仍取决于原句。
- `regression()` 重建 52 组长度边界和 72 组中外文行内／分段对照。分段对照的两个目标分别计分，共 320 个目标。

每例的 `input` 只有原文、目标语言、可选原文列表、页面与局部语言提示。区间统一为 JS UTF-16 左闭右开。`expected` 区分应译、已是目标语言、原文范围外三类。候选只能读取 input，不能获取来源、套件、样本序号、真实边界或标签。

## 限制

来源语言是语料标注，未逐条人工复标。能够隔离下载分片中的翻译连通组和规范化重合，不能保证不同来源的语义近似改写完全隔离。跨来源测试是界面文本和合成网页片段，需与真实浏览器行为分开解释。
