# bilingual translate

<img src="public/icon/128.png" alt="bilingual translate" width="96" />

网页翻译浏览器插件，双语对照呈现。

支持微软翻译、谷歌翻译、Chrome 本地翻译、Chrome Gemma 4、自定义接口、DeepSeek 和 OpenRouter。

## 安装

```bash
pnpm install
pnpm build
```

构建结果位于 `.output/chrome-mv3`，可在浏览器扩展管理页面中以开发者模式加载。

## 构建 ZIP 和 CRX

在待发布的提交上执行以下命令。脚本按本机日期生成 `yyyy.MMDD.序号`，取本地和 origin 当天最大序号加一，每天从 1 开始。

```bash
tag=$(bash scripts/next-tag.sh) && git tag "$tag" && git push origin "refs/tags/$tag"
```

推送 tag 后，从 GitHub Actions 的 **Build ZIP and CRX** 运行页下载同一次构建的两份产物。版本号 `2027.0101.1` 显示为原始 tag，Chrome 内部版本为 `2027.101.1`。

- `bilingual-translate-<tag>.zip` 用于上传 Chrome Web Store，也可解压后在开发者模式加载。
- `bilingual-translate-<tag>.crx` 用于独立分发。

默认每次构建都生成临时密钥，扩展 ID 会变化。如需跨版本保持同一 ID，请在首次发布前将固定的 RSA 私钥（PEM 格式）配置为仓库 Actions Secret `CRX_PRIVATE_KEY`。

## 使用

- **翻译此页**。在工具栏点击扩展图标，选择原文语言、目标语言和阅读模式，再点击「翻译此页」。页面按可见内容分段翻译，滚动时继续。可以停止并还原、只重试失败段落，或点击「显示原文」。
- **翻译一段**。将指针移到段落上，按一下 Ctrl。再次触发可收起译文。点击弹窗底部的「段落翻译」更改快捷键或手势。
- **始终翻译此网站**。在弹窗中开启，当前网站下次也会自动翻译。单次还原不改变站点规则。点击齿轮进入「网页翻译」，可更改站点列表、预览样式和设置语言。
- **更换服务**。弹窗可切换服务。需要令牌或模型时，进入「设置 → 翻译服务」完成配置，点击「测试翻译」只发送示例句。修改目标语言或切换服务后，点击「翻译此页」应用到当前网页。

## Chrome 内置 AI

「Chrome 本地翻译」使用 Translator API，「Chrome Gemma 4」使用 Prompt API。两者都在设备上处理网页文字，无需 API 令牌。

1. 在「设置 → 网页翻译」选择目标语言。使用本地翻译时，自动检测默认先准备英语。需要其他语言包时，先勾选对应的原文语言。
2. 在「翻译服务」选择本地服务，按照「本地模型」中的提示操作。模型可下载时，点击「下载模型」。
3. 等待模型就绪，再点击「测试翻译」。实际可用性取决于浏览器、设备和语言组合。[Chrome 官方要求](https://developer.chrome.com/docs/ai/get-started)

## 数据与隐私

- **输入框翻译**默认关闭。开启后在文本末尾连按三次指定键，当前输入框的文字会发送给微软翻译。返回前继续输入，扩展会保留新草稿。
- **视频字幕**默认关闭。字幕使用微软翻译、谷歌翻译或 Chrome 本地翻译。网页服务为大模型时，字幕使用微软翻译。YouTube 配音使用浏览器语音合成，朗读时静音原声。
- **缓存**保存于各网站的本地存储中，包含原文和译文，网站脚本也能读取。可在「数据管理」关闭缓存，或在弹窗中清除当前来源的缓存。
- **迁移偏好**包含自动翻译的网站列表，分享前请检查。导入和导出均跳过令牌、代理、接口地址、模型、提示词和计数。

## 参考

基于 FluentRead 改造重写，参考 Kiss Translator 功能实现

- https://github.com/Bistutu/FluentRead
- https://github.com/fishjar/kiss-translator

## 开源协议

GNU General Public License v3.0

界面图标来自 Lucide，见 [ISC 许可](public/LUCIDE-LICENSE.txt)。
