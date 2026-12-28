// 页面和扩展设置共用可操作的提示，不把接口返回的原文、令牌或响应体显示到网页。
export function translationError(message: string) {
  if (/401|403|auth failed|api key|令牌/i.test(message)) return '服务拒绝了请求，请检查 API 令牌和访问权限。';
  if (/429|quota|limit|频率/i.test(message)) return '请求过多或额度不足，请稍后重试或检查额度。';
  if (/timeout|超时/i.test(message)) return '请求超时，请稍后重试。';
  if (/model|模型|语言包/i.test(message)) return '模型暂不可用，请检查翻译服务中的模型和语言设置。';
  if (/network|fetch|网络/i.test(message)) return '无法连接翻译服务，请检查网络或接口地址。';
  if (/5\d\d/.test(message)) return '翻译服务暂时不可用，请稍后重试。';
  return '未能获取译文，请重试或在设置中测试翻译服务。';
}
