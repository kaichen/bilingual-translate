# 语言判断第三轮实验

目标是在每个来源同时减少同语多送和漏译。所有新增代码仅用于离线实验。以 `30b5760` 的 [v2](../language/v2/RESULTS.md) 为起点，沿用其[语料、生成和评分协议](../language/v2/README.md)。不改动 v1、v2 源码、原始权重或 A 轮结果。仓库根目录执行命令。

## 验收

1. 界面、正文、已知语种百科、未见语种和 DOM 混排各自满足漏译次数 × 200 < 应译数。同语多送次数 × 100 < 目标语数。无目标语的未见语种组此项记为不适用。
2. 每组范围外送译次数不高于同输入的 B0。同语多送也不高于 B0。各组 NN 路由率 ≤ 10%，单线程热态 p99 < 1 ms，推断使用的所有附加权重、词表合计 ≤ 256 KiB。重复计算和按需载入不免除计量。不得合并来源、改变分母、舍弃难例或按显示精度取整。
3. 每例只读取生产时可见的原文、用户目标和来源设置、语言提示及语义区间。逐例无状态。禁止按句子特判、根据语料编排推断语言、利用合成样例两侧动作相反的性质，或给无提示组补真值提示。去掉边界的 flat 单列。核对 v1 固定回归和开发集。
4. 先在开放数据比较候选，优先满足全部条件。若开发数据上存在难以消除的错误，保留原门槛，用跨偏好重放量化风险。漏译和范围、预算均合格时，优先降低各来源中最高的同语多送率，同分按等权整例正确率、漏译次数、权重依次选择。若没有控制住漏译的方案则继续开发。
5. 冻结每轮源码、资产摘要、开发选择和基线后单独提交。B 和 C 使用 v2 已隔离的数据和原始种子，按顺序独立评分。每批只验证一个冻结的新方案，同时对照 B0、v1、v2。已评分批次保留结果，只允许汇总判断是否达标，不能复用原文、逐例错误、目标或样本子集来调参。若 B 达标，用相同方案独立确认 C，否则只在开放数据上改进后重新冻结。未通过不改生产默认判断。

## 数据边界

原文、模型和临时产物均放在仓库忽略的 `.agents/out/language-v3`。准备数据时允许读取原分区的去重键和完整性摘要。拟合只用专门的训练分区。选型只读取开放开发输入。保留 [v2 冻结记录](../language/v2/freeze-a.json) 和 [A 轮报告](../language/v2/result-a.json)。

## 字系对照

```sh
mise exec -- pnpm exec node scripts/language-v3/search/train.mjs
mise exec -- pnpm exec node scripts/language-v3/search/evaluate.mjs base both-1
```

仅用 v1、v2 开放训练数据。对中文和日文、俄文和乌克兰文分别统计单字与相邻双字，量化对数频率比，合计 16,384 字节。比较相同的 `han35` 短句策略和加表策略。只测单段且字母数低于 60 的开发输入。界面漏译 9 → 8，同语多送 546 → 453，范围外送译 80 → 70。正文漏译均为 4，同语多送 93 → 54。该对照未满足上线标准。

## 独立界面训练数据

按 [v2 步骤](../language/v2/README.md) 先准备旧分区。新增 [OPUS KDE4 v2](https://opus.nlpl.eu/datasets/KDE4) 的 10 个英译语对，使用 [Moses 双语文本](https://opus.nlpl.eu/download-formats)。数据来自 KDE 本地化贡献者，引用 Jörg Tiedemann, 2012, *Parallel Data, Tools and Interfaces in OPUS*。原始归档与许可留在本地，项目中仅记录[下载地址和校验值](kde.json)。

```sh
agent-python -B scripts/language-v3/training.py --fetch
agent-python -B -m unittest discover -s scripts/language-v3 -v
```

以规范化英文原句为组。任一原句或译文与 v1、v2 分区重叠就移除整组，另排除占位符和跨语种同形冲突。产生 138,023 组共 1,066,886 条。测试逐条核对规范化文本唯一性和分区隔离，检验训练文件摘要。第二次运行可省略 `--fetch`。

## 补充开发集

用 [LibreOffice 26.2.2.2](https://download.documentfoundation.org/libreoffice/src/26.2.2/) 的翻译源包检查界面文案跨软件表现。只作开放诊断，不参与拟合或替换主验收组。安装 GNU gettext 后运行 `agent-python -B scripts/language-v3/locale_data.py --fetch`。同样按整组排除与旧分区和 KDE4 重合的文本，保留 12,408 组共 124,628 条。原文与归档只保留在本地。

用 `validation.mjs` 的 `office()` 生成固定偏好。B0 漏译 1,217/69,144，同语多送 8,633/30,376，范围外送译 15,418/25,108。v2 相应为 166、3,437、699。

## 媒体文案

接着运行 `agent-python -B scripts/language-v3/media.py --fetch`。从 [Kdenlive](https://download.kde.org/Attic/release-service/24.12.3/src/) 单独保留 2,064 组、19,037 条开放诊断样本。用 [Totem](https://download.gnome.org/sources/totem/43/)、[Rhythmbox](https://download.gnome.org/sources/rhythmbox/3.4/)、[Pitivi](https://download.gnome.org/sources/pitivi/2023/)、[Brasero](https://download.gnome.org/sources/brasero/3.12/) 本地化贡献者的消息训练。按[固定版本](media.json)提取译文，排除重复的文本和原文组后得到 1,535 组、13,923 条。四个新增分区都由 `test_training.py` 检查。

用 `validation.mjs` 的 `editor()` 生成固定偏好。B0 漏译 207/10,467，同语多送 1,637/4,584，范围外送译 3,018/3,986。v2 相应为 12、572、78。

## 聚合词频

`mise exec -- python -B scripts/language-v3/frequency.py --fetch` 从 [wordfreq 3.1.1](https://pypi.org/project/wordfreq/3.1.1/) 的 wheel 提取十种语言的字母词条和频率档。固定 Python 3.12、msgpack 1.1.2，也可使用 pip 内附的解码器。只读取数据，先检验原包摘要。复现时可把相同摘要的包放在 `.agents/out/language-v3/raw/wordfreq.whl`。这份外部词频没有句子、分区或任务标签。取词与统计只依赖固定词频档和训练数据。聚合来源可能包含同一词条或同源网页，不能由此推断网页级独立性。

引用 [Robyn Speer, 2022, wordfreq](https://doi.org/10.5281/zenodo.7199437)。数据按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 提供。感谢 [Google Books Ngram Viewer](https://books.google.com/ngrams)、Leeds Internet Corpus、Wikipedia、ParaCrawl、[OpenSubtitles](https://www.opensubtitles.org/) 和 Marc Brysbaert 等人提供的[免费 SUBTLEX 数据](http://crr.ugent.be/programs-data/subtitle-frequencies)。详见[上游来源与条款](https://github.com/rspeer/wordfreq#license-and-credits)。本仓库不分发词表、原始语料或模型文件。

## 非拉丁短句

```sh
mise exec -- pnpm exec node scripts/language-v3/search/train-classifier.mjs
mise exec -- pnpm exec node scripts/language-v3/search/train-ngram3.mjs
mise exec -- pnpm exec node scripts/language-v3/search/train-ngram3.mjs --freq
mise exec -- pnpm exec node scripts/language-v3/search/fuse.mjs 2
mise exec -- pnpm exec node scripts/language-v3/search/final-evaluate.mjs
mise exec -- pnpm exec node scripts/language-v3/search/final-evaluate.mjs --lo
```

以同一套 1–3 字散列特征合并分类器系数、训练文本分布和聚合词频分布。该组只用 v1、v2 和 KDE4 训练分区及公共词频。两次重训均得到 32,784 字节，SHA-256 为 `4c575c1837a451fea042a44dd4ba9436e7d284fb790ac821bea9c9f317e71f8a`。中日和俄乌分别比较，有明确假名、谚文则直接判别。

单独看少于 60 个字母、非拉丁目标字系至少 2 字且至少为拉丁字母数一半的开发子集。界面漏译 8/1,910、同语多送 12/1,303、范围外送译 11/484。正文为 1/2,556、1/2,429、0/379。保持权重和阈值不变，LibreOffice 诊断（种子 5201）为 93/24,221、195/17,469、89/5,845。短句子集只用于研究，完整评测不按字系或长度筛选。

## 拉丁字母短句

`mise exec -- pnpm exec node scripts/language-v3/train-latin.mjs` 使用 817,065 条训练文案拟合六分类器。加 `--check` 可重训并核对产物。每个词使用带词界的 2–4 字组合和整词特征。英文、法文、德文、西班牙文、意大利文、葡萄牙文保留六路分数。把后四路合为一类会增加英文短句误判。

对比相同大小的两种 4 位量化。在 4,950 条纯拉丁字母的开放界面文案上，逐系数量化与浮点结果有 113 个语种不同。每个特征改存五个逐项均值差和一个公用量程后降至 24 个，权重仍为 98,328 字节。推断直接读取每组三字节。仅按首选语种送译，浮点版漏译、多送、范围外为 30/36/12，新量化版为 29/37/11。正文 13,115 条上相应为 12/14/1 和 12/13/1。这一阶段尚未使用词表、边界推断或拒判。

## 词频融合

```sh
mise exec -- pnpm exec node scripts/language-v3/train-lexicon.mjs
mise exec -- pnpm exec node scripts/language-v3/train-lexicon.mjs --check
mise exec -- pnpm exec node scripts/language-v3/check-latin.mjs
```

从 330,225 个训练候选词中按通用和领域频率选择 36,000 个键。用 256 个六维向量表示各词在不同语言的相对代价。每条存 16 位指纹与 8 位向量索引，另有 1,024 桶的偏移表，共 111,586 字节。26 位散列可能碰撞，只用作附加证据。两次构造的摘要一致。

在相同纯拉丁字母子集上比较权重 0、0.6、1、1.4。使用 0.6 时，界面为 25/30/8，较无词表修复 19 条、新增 5 条错误。正文为 1/3/1，修复 22 条、新增 1 条。Kdenlive 和 LibreOffice 补充诊断的净修复分别为 16、114 条。

## 俄乌词级对照

```sh
mise exec -- pnpm exec node scripts/language-v3/search/train-cyr-lexical.mjs
mise exec -- pnpm exec node scripts/language-v3/search/cyr-lexical-evaluate.mjs
mise exec -- pnpm exec node scripts/language-v3/train-lexicon.mjs --compact
```

按俄、乌各前 20,000 个通用词的频率训练 12,288 字节的差值表。只有两次散列同向时才加权。该表不能推断一个词是否确实存在于字典中。组合候选把拉丁字母词表缩到 33,000 项，归还 9,000 字节。四组开放界面非拉丁短句偏好重放的同语多送由 12/13/12/8 降至 8/8/8/7，漏译从 8/7/12/11 变为 5/7/13/8。第三组增加 1 次漏译，须另查各完整来源。

## 首轮组合

单段内区分长短文本，只有上下文充足时才剥离推断输入中的括注。短句用词级证据和语种分差。长句沿用 v2 的 12,288 字节词表，结合正文覆盖、字形置信和引文格式区分强判定、弱匹配、未知。遇到明确 DOM 槽则独立选择原文区间。只有缺少边界时才推断字系、句终和换行切分。总权重 258,274 字节。

开放数据各组漏译、同语多送、范围外分别为界面 25/44/21，正文 3/12/2，百科 4/13/5，未见语言 11/0/56，DOM 13/52/0。去掉 DOM 边界后为 675/1,315/0。v1 开发集整例正确 30,200/30,320，含全部 320 条固定回归。本次组合未达到上线标准，继续只在开放分区优化。

## 低置信度校准训练集

基础模型固定在 `4b01546`。额外使用 Debian 发行包中 [Audacity](https://deb.debian.org/debian/pool/main/a/audacity/)、[Blender](https://deb.debian.org/debian/pool/main/b/blender/)、[Ardour](https://deb.debian.org/debian/pool/main/a/ardour/) 的 GNU gettext 消息，仅用于第二阶段训练。使用各项目本地化贡献者的原文及译文，不安装包。运行 `agent-python -B scripts/language-v3/calibration.py --fetch` 和上述语料测试。与所有已有分区按原文组排重后保留 33,967 组、274,426 条。基础分类器、通用词频和领域词表不使用这个分区。

## 小型 NN 对照

`mise exec -- pnpm exec node scripts/language-v3/train-calibration.mjs` 训练 48→16→6 的残差网络。另加 `--check` 复建并比对权重。只对基础模型分差不超过 8 的纯拉丁短句训练。按原文组散列的首个十六进制字符留出 0 组做内部检查。训练 29,597 条，分差低于 3.5 的内部检查共 709 条，语种误判由 189 降到 165。权重 3,544 字节，组合后共 261,818 字节。

开放 UI 中按分差 3.5 路由 716/8,763 条。关闭复核、残差系数 0.6、1 和 1.5 的漏译/同语多送/范围外依次为 25/44/21、22/45/19、23/45/20 和 21/49/18。对应 DOM 为 13/52/0、10/51/0、9/51/0 和 10/57/0。复核能修复部分漏译，语种准确率改善没有稳定转化为同语多送下降。仅将其保留为候选。

## 接近同分的短句

`mise exec -- pnpm exec node scripts/language-v3/compare.mjs tied tied-soft` 对照同输入的 B0。省略名称可重放全部候选。可加 `--diagnostics` 单列两个补充来源。自动模式允许保留分数接近的目标语。用户指定原文语种时单独评估允许的语种。对于西里尔文字长段落，使用归一化分差和词组覆盖共同确认；带作者、年份和页码的外文题名保留为未知。

开放界面的漏译/同语多送/范围外分别为 23/36/25 和 24/35/28，DOM 为 9/39/0 和 11/43/0，正文为 3/11/3 和 3/11/4。两者百科均为 4/11/2，未见语种为 8/0/55，固定回归均为 320/320。另做无 NN 消融，将校准语料直接并入基础模型。仅重训字形、仅重建词表、两者同时更新，界面分别为 25/34/31、30/37/32、26/36/31，漏译均超限。没有用重复训练的权重接入校准器。

## 偏好重放

`mise exec -- pnpm exec node scripts/language-v3/sensitivity.mjs tied tied-soft` 固定开放原句，换 8 组用户偏好和 DOM 搭配。第一组与开放基准一致。结果是相同语料上的压力测试，不是 8 组独立估计。下表为达到或超过限值的次数。

| 来源 | tied 漏译 | tied 多送 | tied-soft 漏译 | tied-soft 多送 |
|---|---:|---:|---:|---:|
| 界面 | 6 | 8 | 7 | 8 |
| 正文 | 0 | 0 | 0 | 0 |
| 百科 | 0 | 6 | 0 | 6 |
| 未见语种 | 0 | — | 0 | — |
| DOM | 2 | 0 | 2 | 1 |

另试用每种拉丁语言的前 30,000 或 90,000 个通用词训练字形分类器并重训独立校准器。沿用 tied，在界面上分别为 24/42/27 和 28/39/24，均未改善同语多送。未选入候选。

## 原文列表的弱匹配

保留已确认的俄语。其余西里尔长段仅在三元组和整词覆盖均有支持时才允许命中俄语原文列表。自动模式照常放行未知语种。相比 `b23c58d`，tied 和 tied-soft 在开放未见语种上均由 55/2,180 降到 37/2,180 次范围外送译，漏译仍为 8/3,940。其余主来源、flat 和 v1 开发集计数不变。

另在相同 33,000 个词的预算下，分别提高领域频率、字形模型与词频冲突、两者的排序权重，并独立重训校准器。tied 在开放界面上分别为 23/36/21、22/36/27 和 24/36/22，同语多送均无下降，不引入额外分支。

## 标识符

`mise exec -- pnpm exec node scripts/language-v3/train-identifiers.mjs` 从三份界面训练数据按语言统计 40 字符以内含大写字母与数字、无小写字母的 ASCII 串。每个语种存一个 16 位计数，另加 `--check` 核对重训结果。只看形态，不保存码值或具体词。462 条中，出现量达到最大值一半的语种有英语和日语。目标语在此集合时保留原文，指定来源时需与集合有交集。总权重 261,840 字节。

`mise exec -- pnpm exec node scripts/language-v3/compare.mjs codes codes-soft --diagnostics`。相对 tied、tied-soft，界面均少 9 次多送、23 次 NN 路由，DOM 均少 4 次多送。其余主来源和固定回归不变。codes-soft 在界面为 24/26/28，DOM 为 11/39/0，两个补充诊断来源分别为 25/39/25 和 251/413/253。局限是同一标识符可以跨语言沿用，训练分布不保证代表新软件。

## 词义与品牌混排

对照 `names` 和 `names-soft`。当大写编号串的词表命中且分差至少为 8 时保留原语言判断。短标题在首次字系判定失败、含两字以上本地文字以及一个拉丁字母品牌词时，额外用本地文字推断，区间仍覆盖全段。界面分别为 22/25/25、23/24/28，DOM 分别为 9/34/0、11/38/0。两候选相对 codes、codes-soft 在界面上各少 1 条漏译、2 条多送，Kdenlive 少 1 条多送，LibreOffice、正文、百科、未见语种和 v1 计数不变。

## 分轮冻结与重放

运行 `mise exec -- pnpm exec node scripts/language-v3/experiment.mjs select b` 仅使用开放集选型。复核用 `verify b`。先提交冻结文件，再用 `final b` 评分一次。后一命令将摘要和总计写到 `.agents/out/language-v3/holdout-b.json`，按原字节保存为 `scripts/language-v3/result-b.json` 并提交。随后将参数换成 `c`。旧批次只读报告，不得重新评分。若源码迭代，使用对应冻结提交重放当时的开放集。

冻结记录包括源码摘要、v2 记录摘要、各权重大小和摘要、选型顺序与参数、各组分母、结果计数和整例正误位图摘要。核对 v2 权重、B0 基线和 320 条回归。实际计时参与选型，只要求重放的门槛判断一致。正式评分先要求已提交的冻结文件与本地逐字节相同，再完整重放、独占创建该批次的本地标记，最后才通过 v2 校验并加载指定盲测数据。B 达标则 C 必须复用 B 的完整选择记录，仅批次字母可变。

## 浏览器重放

先验证 Chrome 能单独启动，再执行 `mise exec -- pnpm exec node scripts/language-v3/check-chrome.mjs names-soft`。冻结后用 `b` 或 `c` 代替候选名可核对冻结摘要。只加载开放数据，禁用网络，注入实际权重。每个输入对照 Node 的 UTF-16 区间和前向次数。用生产抓取器及 v2 实验适配器检验隐藏内容、受保护节点、链接身份、还原和迟到响应。翻译服务由本地函数代替。

Chrome 159 预检中，names-soft 的 77,226 例结果逐一相同。五个主来源热态 p99 依次为 100、100、400、300、200 微秒。此处是识别耗时，不包括翻译服务，也不代表扩展已经切换默认实现。

## 低分差的词级复核

用 `terms` 和 `terms-soft` 分别复核残差系数 1 和 0.6。短句目标语分差不大于 3.5 时检查每个词的代价。整句平均代价不超过 2，或最具辨识度的词以至少 6 的分差支持该目标语，可保留原文。并列支持不同语种的词不构成唯一强证据。自动模式下，带末尾快捷键缩写且同语判断分差低于 3.5 时回退到送译。复用已有词表，不额外增加权重。

| 开放集 | terms 漏译/多送/范围外 | terms-soft 漏译/多送/范围外 |
|---|---:|---:|
| 界面 | 20/21/25 | 22/20/25 |
| 正文 | 4/11/3 | 4/10/4 |
| 百科 | 4/11/2 | 4/11/2 |
| 未见语种 | 8/0/37 | 8/0/37 |
| DOM | 13/32/0 | 13/34/0 |
| Kdenlive 补充诊断 | 26/35/23 | 33/33/24 |
| LibreOffice 补充诊断 | 271/401/225 | 275/395/239 |

固定开发输入的五个主组均通过，固定回归均为 320/320。两候选在 8 次偏好重放中，界面漏译、多送分别有 6、5 次超限，百科多送有 6 次超限，DOM 漏译有 2 次超限。正文和未见语种均未超限。即便开放基准通过，也须以独立盲测确认。

## C 轮开放压力测试

B 报告提交在 `3151f01`。不读取该轮逐例误差。用 `agent-python -B scripts/language-v3/extended.py` 从 WiLI 的 train 文件只提取原有开放 unknown 的 51 个语言代码。剔除与既有分区和模型训练数据重复的组及规范化文本，保留 14,308 条。只做开放测试，不训练模型。

`mise exec -- pnpm exec node scripts/language-v3/pressure.mjs terms-soft` 将每条原句分别设为六种目标语，全部使用自动原文。只量化用户偏好的影响，不能看作六倍独立样本。正式五组分母和排序不变。

| 开放组 | 漏译 | 同语多送 |
|---|---:|---:|
| 界面 | 259/47,743 | 70/4,835 |
| 已知语种百科 | 31/23,600 | 46/2,494 |
| 未见语种 | 134/36,720 | — |
| 扩展未见语种 | 335/85,848 | — |

## 外文书目与本地注记

对照 `context` 和 `references`。有年份的外文书目可以从开头的汉字标题和末尾的西里尔文字注记取得线索。含连续正文时不这样处理。对以大写词开头且频繁出现书目编号或混合字系的条目保留未知回退。对原先被页码规则误判的连贯正文再核对词汇和三元组覆盖率。

`references` 在六目标语压力测试中将已知语种百科的漏译和多送从 31/46 降至 27/41，原未见语种及扩展未见语种漏译从 134、335 降至 130、328。固定开放输入上，正文多送 10 → 9，百科与未见语种的范围外送译分别 2 → 1、37 → 36，其他主计数不变。直接把大写多且含年份的段落判为未知会使正常书目多送，未采用。

## Qt 多媒体开放开发集

`agent-python -B scripts/language-v3/qt.py --fetch` 下载[固定版本](qt.json)的源码包。用 [SMPlayer](https://deb.debian.org/debian/pool/main/s/smplayer/) 和 [Qmmp](https://deb.debian.org/debian/pool/main/q/qmmp/) 组成播放器组，用 [Shotcut](https://deb.debian.org/debian/pool/main/s/shotcut/) 组成编辑器组。只读取各项目贡献者的 Qt 翻译资源。跳过复数、未完成和模板文本。按原文组隔离，先排除前面所有分区，再排除两组间重叠。不使用这些原文训练权重。

`mise exec -- pnpm exec node scripts/language-v3/compare.mjs references --qt` 可复现。播放器 1,338 组、14,908 条，漏译 37/8,228，同语多送 44/3,586。编辑器 1,270 组、11,691 条，漏译 23/6,304，同语多送 34/3,034。两组都是额外开放开发输入，不替代正式评测。

## 文言与现代中文

`classical` 仅在长段中检测成组文言虚词。出现至少 6 次且多于现代常用虚词时保留中文弱证据，指定中文原文仍能送译。重放六目标语，开放未见语种漏译 130 → 125，扩展组 328 → 313。已知百科和界面不变。正式开放输入、v1 开发集与 Qt 两组的计数不变。对比过额外 4 KiB 和 8 KiB 双字词频表，均新增真中文多送，不使用。

## 俄乌共用字母

`mise exec -- pnpm exec node scripts/language-v3/search/train-cyr-short.mjs` 训练一个短句二分类器，加 `--check` 复建检查。只在原有俄乌判定内区分两者，使用可区分的字母作为强证据。其余取带词界的 2 至 5 字串和整词。正式权重只用四个基础训练分区内的 96,869 条文本和两种语言各 80,000 个通用词。试算过加入校准来源中未被拉丁 NN 使用的非拉丁文本，最终仍保持分区独立。

对比 8,192、12,288 和 16,384 槽后，选用 16,384 槽、每项 6 位的版本。共 12,296 字节，替换原俄乌词频表，总计 261,848 字节。长段使用原模型。

`narrow` 和 `narrow-high` 的分数偏移分别为 0.5 和 0.75。界面分别为 20/21/21、21/20/21，正文均为 4/8/4，DOM 均为 13/31/0。播放器均为 34/38/27，视频编辑器为 17/26/23、18/25/28。百科、未见语种及固定回归不变。

## 媒体词汇优先级

两个候选分别将训练词频的排序系数从 0.7 提到 0.85 和 0.98。只调整由训练文本决定的词表取舍，每套词表重新训练自己的低置信度网络。词表仍为 33,000 项。先前的消融只检验 GTK 开发输入。引入新增 Qt 开发集和独立俄乌模型后再对照，避免把一个软件上的平局当成通用结论。

```sh
for p in media technical; do
  mise exec -- pnpm exec node scripts/language-v3/train-lexicon.mjs --priority=$p
  mise exec -- pnpm exec node scripts/language-v3/train-calibration.mjs --priority=$p
done
mise exec -- pnpm exec node scripts/language-v3/compare.mjs media technical --qt --diagnostics
```

训练命令加 `--check` 可逐一复建检查。界面漏译/同语多送/范围外分别为 23/20/20、22/20/20，正文为 5/9/4、5/8/4，DOM 为 12/31/0、12/30/0。两组 Qt 文案均通过漏译和同语多送门槛。Kdenlive 同语多送均为 26/4,584，LibreOffice 为 344/30,376、352/30,376。后两项仅作补充诊断。再将排序系数提至 1 或 1.4，百科多送分别为 12、13 次，超限。

## 本地文字与弱覆盖的引文

`regional` 继承 `technical`。当英语、法语长引文两端出现不支持的文字体系，或带本地数字与句号时，保留未知回退。法语在词汇覆盖和分差都不足且多次出现扬抑符时也回退。俄语页码须同时满足词和三元组覆盖率合计低于 0.75 才触发。全角数字先归一化。未知时自动原文送译，指定原文则按已有未知规则过滤。

`mise exec -- pnpm exec node scripts/language-v3/pressure.mjs technical regional` 对照六目标语。未见语种漏译 132 → 113，扩展组 330 → 286，界面与已知百科的计数不变。固定开放输入上未见语种的范围外送译 37 → 30，其余主组不变。去掉 DOM 边界的诊断中漏译 678 → 675，同语多送 1,313 → 1,316。

另试过无标点纯汉字短词追加单字频率，两个 Qt 组共少 5 次多送，主组无变化。匹配圆括号内禁止断句可修复 1 条未见语种漏译，但 flat 新增 1 次多送。扩大到缩写保护使旧开发集新增 30 条错误。以上补充尝试均未纳入候选。

用 `mise exec -- pnpm exec node scripts/language-v3/sensitivity.mjs regional` 在八组偏好下复核。界面漏译 4 组超限，最高 0.578%，同语多送 5 组超限，最高 1.570%。百科同语多送 6 组超限，最高 1.533%。其余项均在门槛内，未见语种漏译最高 0.428%，DOM 漏译及同语多送最高为 0.475%、0.750%。这些是同一批开放原文的敏感性检查。
