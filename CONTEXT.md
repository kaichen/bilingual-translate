# CONTEXT.md — 领域术语表

本文件给项目里反复出现的概念命名，统一架构与领域用语。操作指南见 `AGENTS.md`。

## 翻译服务（Provider）

一个可被选用的翻译来源——机器翻译引擎或 AI 大模型（deepseek、microsoft、google…）。名字常量集中在 `config/option.ts` 的 `services`。当前保留微软、谷歌、Chrome 本地翻译、TinyTranslate 本地翻译、Chrome Gemma 4、自定义接口、DeepSeek、OpenRouter 八个翻译服务。

## Provider 注册表（Provider Registry / PROVIDERS）

`providers/registry.ts` 中的单一真相源：每个 Provider 一条记录，描述它的全部静态事实——

```ts
{ name, kind: 'machine' | 'ai', url?, models?, needs: Need[], bilingualOnly?, batchSize? }
```

`servicesType`（能力集合与谓词）、`urls`、`models` 都是对 `PROVIDERS` 做一次 **派生（derived view）** 得到的，不再手工与之并列维护。新增 Provider = 往 `PROVIDERS` 加一条记录 + 往下拉 `options.services` 加一项展示。

> 注册表是**纯数据**，不 import 任何 service 实现，故可在 vitest 下直接 import 并测试派生结果。

## 能力词表（Capability / needs）

一个 Provider 需要哪些配置字段，用 `needs` 数组声明，取代过去散落的 5 个 `servicesType` Set 与一批硬编码服务名谓词：

`token · model · proxy · customUrl · nativeAI · localModel`

服务设置根据 `needs` 决定显示哪些输入框。业务逻辑使用注册表提供的能力判断（其中 `isOnDevice` 统一涵盖 `nativeAI` 与 `localModel`）。

`Config` 构造函数统一加载持久化与导入配置，忽略已移除服务的字段和映射；已移除的服务选择回到默认服务。

## 配置与请求归属

`config/store.ts` 由后台加载。设置页和弹窗通过 `savePreferences` 提交字段，后台按顺序验证、合并并写入。普通修改递增 `revision`。会影响翻译的修改还会更新 `routeId`。连接字段保留在设置页草稿里，点击「保存连接」后一起生效。读取失败时保留磁盘数据，暂停翻译。

内容脚本只接收 `config/config.ts` 生成的页面偏好及校验结果。服务地址、令牌、模型、模板和完整站点列表留在扩展可信上下文。浏览器提供的标签、frame 和 document 标识确定请求归属。每次翻译同时带上用途、服务、`routeId` 和 `requestId`。

`background.ts` 按用途校验服务。`providers/request.ts` 固定发出请求所需的参数，合批、拆批和重试使用同一份快照。排队期间配置变更会取消旧任务。页面撤销或移除段落时，`cancelTranslation` 只移除自己的订阅。合批的最后一个订阅退出后中止网络请求。

## 翻译调度与缓存

- `translate/translateApi.ts` 合并页面内的相同任务，`translate/translateQueue.ts` 调度待翻译段落。交互请求和当前字幕优先，等待越久优先级越高。
- `providers/batch.ts` 在同一文档、用途和配置内合批。服务测试、输入框和当前字幕独立发送。谷歌最多 15 段，微软 30 段，云端 Chat 10 段。标记损坏时按段回退。
- `providers/network.ts` 在所有标签之间共享 HTTP 并发额度。重试前先归还名额，遵守 `Retry-After`。每次网络操作最多重试两次。云端请求的总等待上限为 45 秒。微软认证过期时单独刷新令牌。
- `translate/cache.ts` 在后台按页面来源隔离缓存。内存最多 256 条，IndexedDB 最多 2,000 条，24 小时过期。关闭缓存、无痕页面、草稿和服务测试跳过该缓存。清除前签发的写入凭证失效。仅主动清除时访问网站中的旧版缓存键。
- `translate/cache-key.ts` 对接口、模板、模型、语言、协议版本和原文等影响结果的参数计算摘要。样式变化仅更新显示，不重译。

## 视频字幕服务

`providers/registry.ts` 的 `subtitleServiceOf` 允许微软、谷歌、Chrome 本地翻译和 TinyTranslate 本地翻译处理字幕。选择云端大模型或 Chrome Gemma 4 时，字幕使用微软翻译。

`youtube-timedtext-hook.content.ts` 在页面主世界捕获字幕响应。`main/subtitles/bridge.ts` 只传递轨道标识和正文，接收端检查消息来源、地址和视频 ID。`main/youtube-subtitle.ts` 管理 YouTube 按钮和播放器事件，`main/subtitles/substack.ts` 按原生轨道、WebVTT、转录面板和可见字幕选择来源。

`main/subtitles/sources.ts` 解析字幕。`timeline.ts` 用起点和文字识别同一轨道内的行，重复响应沿用进行中的任务。优先处理覆盖当前时间的字幕，随后预读未来 75 秒内的内容。切换视频、轨道或翻译配置会使旧结果失效。`overlay.ts` 负责显示，等待时显示省略号，失败或没有译文时保留原文。关闭 CC、暂停、跳转或关闭配音时，`youtube-dub.ts` 停止朗读并恢复扩展改过的静音状态。

## 服务分发

`providers/service.ts` 将服务名绑定到翻译函数。`providers/llm/chat.ts` 复用 OpenAI 兼容请求，对各服务定制请求头和温度。`providers/llm/template.ts` 用回调插入原文和目标语言。Chat 批次使用 `[[n]]` 分段。微软、谷歌、Chrome 内置服务和 TinyTranslate 各自实现协议。

## 正文和站点规则

`main/dom.ts` 将候选项归一为整块元素或同一父节点下的一组相邻节点。普通文章优先观察段落与标题，在可见时提取内容。混排列表、引用和评论仍按整个容器分组。`main/trans.ts` 跟踪可见性、原文变化、移除和还原。视口观察器向下多预译一屏（`rootMargin` 底部 `100%`），滚动时按最近进入批次优先、批次内先视口后预取并按阅读顺序调度；仍在排队中的旧批次预取段落滚入视口后随最新批次提权。X 的时间线根、展开和路由处理在 `main/site-rules/x-timeline.ts`。

`main/site-rules/index.ts` 注册每个站点的 `SiteRule`。数组形式的 `selector` 用首项批量扫描，悬停时依次向上查找。用 `ignoreSelector` 排除区域，`rootsSelector` 限制范围，`segmentSelector` 拆分容器。`autoScan: false` 关闭通用遍历。`skipNode` 补充单节点判定。`expand` 指定显示对照译文时需要解除截断的层级。扫描期间不写样式。

`main/segments.ts` 只提交可译正文与编号。成对的 `⟦1⟧…⟦/1⟧` 对应原内联节点，单编号保留代码或控件的位置。长段落按句末、空白和字符边界拆分。仅译文模式先校验编号和嵌套，再复用原节点。结构损坏或返回 HTML 时保留原文，用纯文本显示对照。还原时只撤销仍属于本次写入的改动。

`translate/urls.ts` 用同一套单编号保护 `http://`、`https://` 和 `www.` 开头的网址。页面在长段切片前处理，字幕、输入框等直接消息在后台查缓存前处理。网址只保存在当前调用中，所有服务和翻译缓存都使用占位文本。译文按编号原样插回网址。遇到漏号、重号或损坏的编号时，只重译编号之间的正文，按原序拼回。

## 原文语言（sourceLanguages）

全局配置 `sourceLanguages: string[]` 表示「只翻译这些语言」，空数组即自动检测、全部翻译。旧配置的单值 `from` 在 `Config` 构造时迁移；构造时还会去重，并只保留 `options.to` 里有、且不等于当前目标语言的值（设置面板隐藏了目标语言的勾选框，留着它用户清不掉，会导致什么都不翻译；导入的配置同理）。所有服务的翻译缓存 key（`translate/cache-key.ts` 的 `buildKey`）都含排序后的原文语言列表（空列表为 `auto`），改了列表不会读到按旧列表缓存的译文。

## 语言检测

页面侧只有一个语言闸：`utils/common.ts` 的 `shouldSkipTranslation`（业务代码经 `translateApi.ts` 的 `shouldSkipByLanguage` 调用）。没有文字、已是目标语言、或**确定**不在原文语言列表内的文本跳过；判断不出语言时放行。`trans.ts` 在插入加载提示前对可译正文判断一次，然后以 `skipLanguageCheck` 调用 `translateText`。视频字幕不走这道闸（字幕行几乎都很短，按页面语言判断会变成按 YouTube 界面语言判断）：YouTube 字幕用 `subtitleLanguageFromUrl` 从 timedtext 地址取字幕轨语言（自动翻译时取 `tlang`，否则 `lang`），经 `shouldTranslateSubtitle` 判断——已是目标语言、或勾选了原文语言而字幕语言不在其中则不翻译，其余以 `skipLanguageCheck` 调 `translateText`，拿不到语言就直接翻译；Substack 字幕拿不到语言，直接 `skipLanguageCheck` 翻译。

`detectTextLanguage(text, pageLanguage)` 返回 `{ language, certain }`，顺序：先看文字种类（假名→日语，韩文→韩语，纯汉字→日语页面按日语、其余按中文，中日韩文字按 3 倍权重压过夹杂的拉丁字母，持平算中日韩），这些结果确定；拉丁/西里尔字母满 60 字符才用 franc（结果确定），否则跟随页面语言（非拉丁语页面里的短拉丁文本按英语，短西里尔文本默认俄语），这类结果**不确定**；阿拉伯、泰、希腊、天城文等其他文字占多数时不论长短都用 franc，认不出就当未知，绝不取页面语言。不确定的结果只用来判断「已是目标语言」，不用来把文本排除出原文语言列表。页面语言以函数传入，只有纯汉字、短拉丁/西里尔文本这几个分支才求值。`getPageLanguage` 用 `collectPageSample` 递归 `childNodes` 从 `main, article` 或 body 收集前 2000 字符（不用 `innerText`，免得强制布局；跳过 script/style/noscript、`[hidden]`、本扩展注入的译文/加载/重试/提示元素和单语模式下已换成译文的 `[data-bt-translated]` 节点，双语模式的原文节点保留），不足 200 字符时用 `html lang` / meta 声明。结果按地址缓存：样本不足 2 秒过期、样本足够 10 秒过期，地址变了立即重算。

Chrome 本地服务不在页面侧按原文语言列表过滤，由后台 `resolveSource` 用 `LanguageDetector` 逐段判断。未勾选原文语言时，只要检测出语言就翻译，不看置信度；检测不出才保持原样。勾选了原文语言时，检测结果必须在列表内，否则保持原样；置信度低于 0.5 或检测不出时，只勾选一种就按它翻译，多选则保持原样。只勾选一种原文语言时语言检测器可有可无：检测器不存在或未下载就直接按该语言翻译，也不计入可用性和初始化。谷歌、微软一律让服务自动检测。

## Chrome 内置 AI

`providers/translate/chrome-builtin-ai.ts` 直接在扩展 Service Worker 调用当前 `Translator`、`LanguageDetector`、`LanguageModel`。`chromeTranslator`（Translator API）和 `chromeGemma`（Prompt API）是两个独立服务，共用这一套实现；引擎由 `registry.ts` 的 `chromeEngineOf(service)` 从服务名派生，不再有单独的引擎配置项。`nativeAI` 能力用于设置展示与请求路由。

Gemma 4 模型由 Chrome 的实验配置和组件分发管理，扩展不传模型名称。Prompt 的真实输入语言包含英语系统提示和源语言，输出声明目标语言；翻译提示与分块逻辑位于 `providers/llm/chrome-prompt.ts`。

下载由设置面板的 `initializeChromeAI` 显式启动，`getChromeAIStatus` 返回下载进度。后台跨页面串行执行原生任务，复用检测器和当前语言对会话（会话键用 `chromeLanguage()` 归一化后的源、目标语言，`zh-Hans` 与 `zh` 视为同一个），空闲 60 秒销毁。Prompt 每块从仅含系统提示的基础会话克隆并释放，预留一半上下文给输出。

大模型会话必须带 `samplingMode: 'most-predictable'`，否则 Chrome 154 的 Gemma 4 直接返回 unavailable。页面一次放行最多 8 个大模型请求，后台把排队中同配置的短段落用 `[[n]]` 标记合并成一次推理（`translateBatchWithPrompt`）；标记缺失或重复时逐段重译。短文本按每字符 2 个 token 粗估，不调用 `measureContextUsage`。

原生翻译请求携带配置快照、requestId 和推理超时；后台通过 AbortSignal 处理超时，`cancelTranslation` 按发送文档隔离取消。确定性的模型/语言状态不会走网络重试。缓存包含引擎、原文语言列表和 Prompt 模板版本，防止读到旧原生译文。

## TinyTranslate 本地离线翻译

`providers/translate/tinytranslate.ts` 与 `providers/tinytranslate/*` 提供基于开源 Rust WASM（`public/wasm/tinytranslate*.wasm`）的本机离线神经机器翻译，通过 `localModel` 能力词表接入注册表、设置页和后台路由。

推理按以下顺序选择。两个加速开关默认关闭，切换时更新 `routeId`。设置页徽标显示最近成功执行的推理后端，命中译文缓存不会更新徽标。

1. 后台 `paceapi.ts` 仅在开启、HTTP 回环地址有效且有对应主机权限时，携带 Bearer 密钥请求 `/v1/translate`。单段传 `text`，微批传同序 `texts`。拒绝重定向，2 秒超时。鉴权、缺包、响应格式或连接错误转本地，用户取消不重试。状态查询用 `/v1/translate/status` 检查语对。浏览器未下载权重时也能使用就绪的 PaceAPI。URL 解析认可 `[::1]`，当前可选权限只声明 127.0.0.1 和 localhost。
2. `offscreen/router.ts` 为实验性 WebGPU 串行复用一个工作区，仅处理 beam=1 的单段。超长、嵌套标记、不支持的字符、初始化失败或设备丢失回退 WASM。
3. 默认使用 1–3 个独立 Worker 和自编译的 Apache-2.0 relaxed WASM。
4. relaxed 不兼容时退回单槽 simd，再退回 scalar。

MV3 Offscreen Document 通过 `offscreen/pool.ts` 按需启动 1–3 个 Worker。后台 `tinyTranslateHost` 用 Port 按请求 ID 调度和取消，空闲 60 秒释放。每个 Worker 独立选择 `relaxed → simd → scalar`，复用 core 与最多 3 个 LRU 语对。选用本地服务或完成下载后，仅在所需模型齐备且空闲时预热主槽。解码每 12ms 让出事件循环，从第 48 步起每 16 步检查停滞或异常重复，熔断时释放流并报错。

默认使用独立 Worker 池。可用 `VITE_TINYTRANSLATE_BACKEND=single pnpm build` 对照单槽，或用 `VITE_TINYTRANSLATE_BACKEND=mt pnpm build` 开启 COOP/COEP 和共享内存并行计算。隔离不可用、MT 启动或计算失败时回退独立 Worker 池，副槽启动失败后回退主槽。

模型权重不打入扩展安装包，仅由设置页显式发起 `initializeLocalModel` 从 `https://dkaraush.github.io/tinytranslate/models/` 按需下载 `.ttpack.gz`，经 `DecompressionStream('gzip')` 解压并校验前 8 字节魔数 `TTPACK03` 后存入独立 IndexedDB（`bilingual-translate-models`）。翻译期绝不静默下载；`getLocalModelStatus` 与 `clearLocalModelCache` 直接在后台侧读写模型库，其中下载与清除仅限扩展自身页面调用。`store.ts` 的 `missingFiles()` 优先使用 `getAllKeys()`（回退 `openKeyCursor()`）仅查键名、避免反序列化大体积模型 `ArrayBuffer`，并配合 `host.ts` 的内存 `verifiedFiles` 缓存（在 `clearCache`/`initialize`/缺包异常时递增 epoch 失效）消除逐段重复查库开销。

`registry.ts` 为 `tinytranslate` 声明 `batchSize: 4`，`translateApi.ts` 据此放行前端队列并发至 `4 × 槽数` 以消除 IPC 空窗并向后台供料。后台 `tinyTranslateHost` 按 `[batchKey, src, tgt, ctrlMask, beam, priority]` 严格隔离文档、语对与优先级做机会式短段微批（Worker 忙时队列自然攒批、空闲首批开 15ms 聚合窗）：网页参数为 `batchSize=4 / maxChars=160 / maxItemChars=80`，字幕为 `2 / 160 / 80`。普通短段与字幕用 `beam=1`，交互、当前焦点、输入、测试及超过 80 字符的正文用 `beam=2`。测试、输入框、交互/当前字幕以及超长或含换行的段落零延迟直通单译。批内采用 `nl_html` 协议（纯文本以 `\n` 拼接走 `is_html=false`；含扁平 `⟦n⟧` 的混合批重写为段级 `<a href="m{segIdx}_{id}">` 后以 `\n` 拼接走 `is_html=true`），拆回严校验行数、非空与标签栈；校验失败时批长 `≥4` 先二分重试，否则逐段降级单译。待发或推理中单条取消仅拒绝自身不伤同批兄弟段，仅当整批全部取消时才向 Offscreen 发送 `cancel`。

由于引擎不内置源语检测，后台 `lang.ts` 复用 `detectTextLanguage` 并在短文本无确定结果时用文字种类兜底，覆盖 82 语白名单与繁简地区 `ctrlMask`；`markup.ts` 将扁平 `⟦n⟧…⟦/n⟧` 桥接为引擎原生 `is_html` 锚点槽位并在嵌套、超 16 槽或含 `<`/`>` 时自动降级按段纯文本翻译，确保零 HTML 泄漏。缓存键通过 `TINYTRANSLATE_CACHE_VERSION`（`ttpack03-v1`）与模型格式绑定，另按 beam、加速开关与启用的回环端点隔离。
