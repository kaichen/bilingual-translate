# 语言判断实验

[查看盲测结果](RESULTS.md) · [冻结的开发集选型](selection.json) · [分项指标 CSV](results.csv)

对照基线为 `676601c` 的网页正文语言判断。实验独立于扩展构建，所有命令在仓库根目录执行。原文和生成的训练文件只保留在 Git 忽略的 `.agents/out/language-v1/`。无需翻译服务、账号或浏览记录。

## 1. 语料

使用 Python 3.12、PyArrow 27 和 curl。以下命令使用已具备依赖的 `agent-python`，也可换成安装了该版本 PyArrow 的 Python。首次准备约需下载 115 MB。后续离线运行去掉 `--fetch`。

```sh
agent-python -B scripts/language/corpus.py --fetch
agent-python -B -m unittest discover -s scripts/language -v
```

[sources.json](sources.json) 固定下载版本与每个原文件的 SHA-256。[splits.json](splits.json) 冻结处理后的样本数和摘要。每行 JSON 包含来源 ID、语言、文本和分组 ID。训练程序仅可使用 `open/train.jsonl`。开发评分用 `open/dev.jsonl`。冻结方案后才用 `sealed` 下的三个主分区和第 8 节的补充语料评分。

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

每例的 `input` 只有原文、目标语言、可选原文列表、页面与局部语言提示。区间统一为 JS UTF-16 左闭右开。`expected` 区分应译、已是目标语言、原文范围外三类。候选只能读取 input。局部提示模拟可观察到的 DOM 区间，评分器不提供来源、套件、样本序号或期望动作。

## 3. 评估器和冻结协议

```sh
mise exec -- pnpm run test:language
mise exec -- pnpm --silent run language
LANGUAGE_SEED=1981 mise exec -- pnpm --silent run language
```

CI 只运行自拟小样本，含 happy-dom 和真实 DOM 抓取函数。完整评分在本地运行。B0 由 Vite 在内存中直接加载 `entrypoints/utils/common.ts`，调用 `shouldSkipTranslation`。它对应网页正文在送入普通翻译服务前的判断。未通过翻译服务或真实用户页面获取答案。

通过 `pnpm --silent run language 路径.mjs 方案名…` 比较候选。模块导出 `create(api, name)`，返回含同步 `predict(input)` 的对象。api 是基线工具模块。输入只含 `text, to, sources, page, local, hints`，不可变。局部提示为 `{start,end,lang?}`。输出 `{ranges: [[start,end], ...], nn: 实际前向次数}`，区间有序且互不重叠，越界或截断代理对终止评分。可选 `identify({text,page,local,hints})` 单独诊断单语识别，评估器把输出归为六种语言之一、other 或 unknown。该调用不计入送译耗时。

每次先跑同序 B0。若应译片段至少一个字母未覆盖，记一次漏译。已是目标语或列表外片段只要一个字母被覆盖，就分别记一次多送或范围外送译。一个目标的全部片段动作正确才得一分。统计相对 B0 的修复数与新增错误数，分别按应译、目标语和范围外片段总数计算三类错误率。各套件有独立分母。延迟按单线程逐例计时，预热 200 例，单位微秒，不含打包、DOM、评分和网络。

开发集用种子 701 的 mono、mixed 各一万条，种子 702 的 stress 一万条，另加 320 个回归目标。只用 train 学参数。允许比较纯规则、线性分类器、纯 NN、固定分工和搜索后的混合分工。禁止读取 sealed、原始分片、逐句特判、用开发集训练或让预测器访问评分元数据。搜索目标是在三类错误数均不高于 B0、额外权重不超过 256 KiB、热态 p99 小于 1 ms 的条件下最大化完整正确数。同分优先漏译更少、调用更少、体积更小。另选 NN 路由比例不超过 10% 的预算方案。种子变化只作稳健性检查。

冻结源码、模型和配置之后，在同源盲测和两个未见来源上一次性比较，分别报告结果，不用盲测重新选型。实验目标为漏译率低于 0.5%、同语多送低于 1%、范围外送译不增。未达到目标时，保留可重放的实验实现，不切换扩展默认路径。

## 4. 当前基线

`mise exec -- pnpm exec node scripts/language/check-baseline.mjs` 核对 [B0 记录](baseline.json) 中的源码、语料、用例顺序、逐例正确性和分套件结果。相同种子三次结果一致。热态 p99 分别为 68.83、93.92 和 71.29 微秒（Node 26.15.1），计时只供同机对照。改用种子 1981 后正确 21,427 / 30,320。

| 套件 | 完整正确 / 目标 | 漏译 / 应译 | 多送 / 同语 | 范围外送译 / 已排除 |
|---|---:|---:|---:|---:|
| 单语 | 8,451 / 10,000 | 106 / 4,958 | 672 / 3,906 | 771 / 1,136 |
| 混排 | 4,333 / 10,000 | 2,464 / 11,694 | 2,483 / 5,260 | 1,063 / 3,046 |
| 扰动 | 8,511 / 10,000 | 115 / 5,043 | 660 / 3,817 | 714 / 1,140 |
| 固定回归 | 218 / 320 | 66 / 196 | 36 / 196 | 0 / 0 |
| 合计 | 21,513 / 30,320 | 2,751 / 21,891 | 3,851 / 13,179 | 2,548 / 5,322 |

单语额外测得六种配置语言加 other 的识别正确数为 7,766 / 10,000，其中 820 条输出未知。混排中当前整段只能全部放行或全部跳过，单纯提高语种分类正确率无法恢复同段的相反动作。开发集是定向构造的压力测试，不能据此推算线上漏译比例。

## 5. 统计与神经分类器对照

先准备语料，再用 Python 3.12 和 NumPy 2.5.5 在本地重训。开发评分各自从仓库根目录加载权重。两者复用同一切分代码，分别对每个有字母的片段执行分类，原文语言范围由代码判定。

```sh
agent-python -B scripts/language/search/train.py
agent-python -B scripts/language/search/train_nn.py
mise exec -- pnpm --silent run language scripts/language/search/code.mjs code
mise exec -- pnpm --silent run language scripts/language/search/nn.mjs nn
```

首轮统计表使用 30 万条样本，2/3 字符组合散列到 4,096 桶。首轮 NN 分语种最多抽取 6,000 条，合计 64,000 条，训练 1,024 → 24 → 11 的 tanh 网络。初始对照同时改变了容量和训练量，不单独归因于网络结构。两套权重在同机独立重训时逐字节一致。详细轮次见 [搜索记录](search/SEARCH.md)。

## 6. 量化对照

```sh
agent-python -B scripts/language/train_compact.py
mise exec -- pnpm --silent run language scripts/language/compact.mjs compact
```

用 30 万条训练原句，按 Unicode 码点统计 1–4 字符组合。16,384 个桶各存 12 维 int8 嵌入。先按有效特征个数的平方根归一化，逐通道恢复尺度，经过 tanh 和线性分类层。保留 float32 的量化系数、分类层和偏置。权重共 197,228 字节。首版切分规则下正确 28,631 / 30,320，单语识别 9,978 / 10,000。与初始 NN 相比，训练量、散列桶、窗口和量化均有变化，不能把增益单独归于 int8。

用同一组语料、特征、批次、轮次和学习率训练无隐藏层的线性分类器。每桶直接累加 11 个语言分数，权重 180,312 字节。首版切分下正确 28,531 / 30,320，单语识别 9,964 / 10,000。两种模型的 JS 预测与 Python 解量化结果在 2,314 条抽样和补充样本上一致。

```sh
agent-python -B scripts/language/train_compact.py --linear
mise exec -- pnpm --silent run language scripts/language/compact.mjs wide-linear compact
```

## 7. 按送译动作消歧

```sh
agent-python -B scripts/language/train_compact.py --tiny
mise exec -- pnpm --silent run language scripts/language/decision.mjs rules stats wide-linear tiny compact blend-2-0
LANGUAGE_SEED=1981 mise exec -- pnpm --silent run language scripts/language/decision.mjs wide-linear compact blend-2-0
```

沿用 [Coding Agent 的首轮搜索](search/SEARCH.md) 发现的句界、术语与局部提示规则。补充对引号、缩写、句首人名和跨文字体系边界的处理。假名或谚文能直接定语种时跳过模型。纯汉字仍做分类。没有训练语种使用的文字体系归入 other。模型只接收文本和语言提示。

先给 11 种语言打分。把最高分与会导致相反动作的最高分相比。例如目标中文且不限来源时，英语和法语都应送译，英法之间的分歧无需额外计算。只翻法语时，同一分歧可以触发第二次判断。

候选 `blend-阈值-系数` 用线性模型起判。动作分差小于阈值时，运行 8,192 桶 × 8 维的 int8 小网络，按「小网络分数 + 系数 × 线性分数」决策。系数 0 表示直接使用小网络。两份权重共 246,276 字节。阈值取 0.5、1、2、4、6，系数取 0、1、2、4。另有五个对照，分别为沿用扩展检测器、统计表、线性、小网络、大网络。

开发集最优 `blend-2-0` 完整正确 30,257，修复 8,775，新增错误 31。共 302 个目标进入小网络，实际前向 309 次。换种子 1981 得 30,230，线性得 30,221，大网络得 30,231。第二个种子只做检查，不重新选型。未采用针对固定标题前缀的清洗或把短句强行并入下一句的规则，以免吞掉独立的外语句子。

## 8. 最终评测设计

准备主语料后，执行 `agent-python -B scripts/language/unseen.py`。它只用没有进入 page 的 Tessera 文档，去掉 11 种已知语言及和既有分区相同的规范化文本。获得 558 个文档的 2,718 条记录，覆盖 337 个语言与文字体系组合。两次独立准备的输出摘要相同。这里只做来源与重叠检查，不参与选型。

- 同源盲测用种子 9301 生成单语、混排各 10,000 例，9302 生成扰动 10,000 例。没有重复计入固定回归。
- 界面文案、网页片段、未见语种分别用种子 9303、9304、9305 生成偏好。三个来源都清空页面和局部语言提示，单独计分。
- 另取 207 个网页文档中 250 对原序号相邻、语言不同且至少一侧可作为目标语的片段。选择第一种可设为目标的语言，另一侧应译。将两段用一个空格拼接，分别隐藏或仅提供边界，保持内容、偏好和真值不变。此处特意要求同一目标内有相反动作，整段决策无法得分。两种视图和 page 有重叠，不能汇总成独立样本。

## 9. 复现实验

安装项目依赖并按照第 1、5、6、7、8 节准备数据和权重。最终对照只需 `search/train.py` 和 `train_compact.py` 的三个模式，早期小网络、线性对照供首轮搜索复现。开发集选型和重放可独立运行。

```sh
mise exec -- pnpm exec node scripts/language/experiment.mjs select
mise exec -- pnpm exec node scripts/language/experiment.mjs verify
mise exec -- pnpm exec node scripts/language/experiment.mjs final
```

`select` 仅输出开发集记录。将源文件、权重和 25 个配置的逐例摘要保存到 [selection.json](selection.json)，提交后再用 `final`。其中 fast 表示本次实测热态 p99 低于 1 ms。`verify` 校验 B0 的源文件、输入与逐例输出，再重跑全部候选。只有 `final` 在复核成功后打开留出语料，比较 B0、五个对照和入选模型。其标准输出为含各分区摘要、分套件和分语种计数、加载权重耗时、热态延迟以及相对 B0 和线性对照配对变化的 JSON。对同一份留出语料重复执行仅用于复现。

## 10. Chrome 复核

用 `mise exec -- pnpm exec node scripts/language/check-chrome.mjs` 在临时无头 Chrome 的离线空白页运行已选候选。Vite 把离线候选打包为独立脚本，文件读取替换成内存权重。逐条校验 30,320 个开发样本的每个送译区间与实际 NN 前向次数，参照为同一份权重的 Node 输出。这里不访问留出分区。

Chrome 159.0.8154.113 中全部一致。脚本压缩后 7,286 字节，另加两份二进制权重，一共 253,562 字节。权重已在内存时初始化实测 0.2 ms，预热后单次推理 p99 约 0.1 ms，浏览器计时精度有限。这里没有把原文发给翻译服务，未改动扩展打包入口。

## 限制

来源语言是语料标注，未逐条人工复标。能够隔离下载分片中的翻译连通组和规范化重合，不能保证不同来源的语义近似改写完全隔离。跨来源测试是界面文本和合成网页片段，需与真实浏览器行为分开解释。
