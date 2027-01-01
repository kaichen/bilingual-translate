<img src="public/icon/128.png" alt="" width="72" />

# bilingual translate · 双语翻译

在 Chrome 和 Edge 里直接读外文网页。**双语对照**把译文放在每段原文下方，方便核对术语和句意。只想查一句？把鼠标移到那一段，按一下 <kbd>Ctrl</kbd>。

[下载最新版本](https://github.com/kaichen/bilingual-translate/releases/latest) · [安装方法](#安装) · [隐私政策](PRIVACY.md) · [反馈问题](https://github.com/kaichen/bilingual-translate/issues)

![双语对照模式下，英文文章每段下方显示中文译文，右侧弹窗显示翻译进度和服务](docs/screenshots/bilingual.png)

## 安装

1. 从 [GitHub Releases](https://github.com/kaichen/bilingual-translate/releases/latest) 下载 `bilingual-translate-<版本号>.zip`，解压到准备长期保留的文件夹。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹。打开外文网页，点击扩展图标，再点击「翻译此页」。

默认使用微软翻译，无需 API 密钥。也可切换到谷歌翻译、Chrome 本地翻译、Chrome Gemma 4、DeepSeek、OpenRouter 或自定义接口。云端服务会收到待翻译内容，部分服务需要自备密钥并可能收费。

## 两种阅读方式

读技术文档时，用「双语对照」逐段核对原文。读长文章时，切换到「仅译文」让段落更紧凑。扩展保留原链接和代码。服务返回的格式标记不完整时，这一段会自动显示原文和纯文本译文。想回看原文，点击「显示原文」即可。

![仅译文模式下，同一篇文章只显示中文，右侧弹窗可以切回双语对照或显示原文](docs/screenshots/single.png)

## 使用

- **翻译此页**。在工具栏点击扩展图标，选择原文语言、目标语言和阅读模式，再点击「翻译此页」。页面按可见内容分段翻译，滚动时继续。可以停止并还原、只重试失败段落，或点击「显示原文」。
- **翻译一段**。将指针移到段落上，按一下 Ctrl。再次触发可收起译文。点击弹窗底部的「段落翻译」更改快捷键或手势。
- **始终翻译此网站**。在弹窗中开启，当前网站下次也会自动翻译。单次还原不改变站点规则。点击齿轮进入「网页翻译」，可更改站点列表、预览样式和设置语言。
- **更换服务**。弹窗可切换服务。需要令牌或模型时，进入「设置 → 翻译服务」填写并点击「保存连接」。接口、令牌和模型会一起生效。点击「测试翻译」只发送示例句。修改目标语言或切换服务后，点击「翻译此页」应用到当前网页。

## Chrome 内置 AI

「Chrome 本地翻译」使用 Translator API，「Chrome Gemma 4」使用 Prompt API。两者都在设备上处理网页文字，无需 API 令牌。

1. 在「设置 → 网页翻译」选择目标语言。使用本地翻译时，自动检测默认先准备英语。需要其他语言包时，先勾选对应的原文语言。
2. 在「翻译服务」选择本地服务，按照「本地模型」中的提示操作。模型可下载时，点击「下载模型」。
3. 等待模型就绪，再点击「测试翻译」。实际可用性取决于浏览器、设备和语言组合。[Chrome 官方要求](https://developer.chrome.com/docs/ai/get-started)

## 数据与隐私

- **输入框翻译**默认关闭。开启后在文本末尾连按三次指定键，当前输入框的文字会发送给微软翻译。返回前继续输入，扩展会保留新草稿。
- **视频字幕**默认关闭。字幕使用微软翻译、谷歌翻译或 Chrome 本地翻译。网页服务为大模型时，字幕使用微软翻译。YouTube 配音使用浏览器语音合成，朗读时静音原声。
- **缓存**由扩展按网站来源隔离，译文最多复用 24 小时。可在「数据管理」关闭，或用弹窗清除本站缓存，包括旧版本保存在网站存储中的记录。
- **迁移偏好**包含自动翻译的网站列表，分享前请检查。导入和导出均跳过令牌、代理、接口地址、模型、提示词和计数。

## 从源码构建

```bash
pnpm install
pnpm build
```

构建结果位于 `.output/chrome-mv3`，可在浏览器扩展管理页面中以开发者模式加载。

使用 Node.js 26、项目指定的 pnpm 和已安装的 Chrome 运行回归检查。浏览器测试使用临时配置、本地网页样本和模拟翻译响应，无需服务令牌。

```bash
pnpm run compile
pnpm run test
pnpm run test:language
pnpm run build
pnpm run test:browser
```

推送到 `main` 或提交 PR 会运行上述检查。只有版本标签触发打包。

语言判断测试使用本地小样本，无需下载语料。另见[离线实验与复现步骤](scripts/language/README.md)和[盲测结果](scripts/language/RESULTS.md)。实验模型未接入扩展。

### 构建 ZIP 和 CRX

在待发布的提交上执行以下命令。脚本按本机日期生成 `yyyy.MMDD.序号`，取本地和 origin 当天最大序号加一，每天从 1 开始。

```bash
tag=$(bash scripts/next-tag.sh) && git tag "$tag" && git push origin "refs/tags/$tag"
```

推送 tag 后，从 GitHub Actions 的 **Build ZIP and CRX** 运行页下载同一次构建的两份产物。版本号 `2027.0101.1` 显示为原始 tag，Chrome 内部版本为 `2027.101.1`。

- `bilingual-translate-<tag>.zip` 用于上传 Chrome Web Store，也可解压后在开发者模式加载。
- `bilingual-translate-<tag>.crx` 用于独立分发。

工作流使用 Actions Secret `CRX_PRIVATE_KEY` 签名，随后校验 CRX3 签名、扩展 ID、版本和包内文件。本仓库的正式 CRX 沿用 `lkifpnapplbhhfkiaaojomeofjbmlgji`，其他分发渠道可通过 Actions 变量 `CRX_EXTENSION_ID` 指定预期值。未配置私钥时，工作流生成临时密钥，产物标记为 `-test.crx`，扩展 ID 会变化。

## 参考

基于 FluentRead 改造重写，参考 Kiss Translator 功能实现

- https://github.com/Bistutu/FluentRead
- https://github.com/fishjar/kiss-translator

## 开源协议

GNU General Public License v3.0

界面图标来自 Lucide，见 [ISC 许可](public/LUCIDE-LICENSE.txt)。
