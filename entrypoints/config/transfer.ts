import type { Config } from './model';
import { options } from './option';
import { providerOf, servicesType } from '../providers/registry';
import { getDomainKey } from '../utils/domain';
import { parseHotkey } from '@/components/hotkey';

// 只迁移明确支持的偏好。即使导入旧版完整配置，也不能把本机令牌转发到新的代理。
const choices = {
  service: options.services,
  to: options.to,
  style: options.styles,
  display: options.display,
  hotkey: options.keys,
  theme: options.theme,
  inputBoxTranslationTrigger: options.inputBoxTranslationTrigger,
  inputBoxTranslationTarget: options.inputBoxTranslationTarget,
  youtubeDubbingSource: options.youtubeDubbingSource,
};
const toggles = ['autoTranslate', 'youtubeSubtitle', 'youtubeDubbing', 'useCache', 'animations'] as const;
const extras = ['sourceLanguages', 'autoTranslateDomains', 'customHotkey', 'maxConcurrentTranslations'] as const;
const keys = [...Object.keys(choices), ...toggles, ...extras] as (keyof Config)[];

export function exportPreferences(config: Config) {
  return JSON.stringify(Object.fromEntries(keys.map(key => [key, config[key]])), null, 2);
}

export function importPreferences(text: string, current: Config): Partial<Config> {
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('JSON 格式有误，请检查引号、逗号和括号。'); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !data.service || !data.to) {
    throw new Error('缺少翻译服务或目标语言，请粘贴完整的偏好配置。');
  }
  if (data.hotkey === 'TripleClickScree') data.hotkey = 'TripleClickScreen';
  if (!('sourceLanguages' in data) && data.from) data.sourceLanguages = data.from === 'auto' ? [] : [data.from];
  for (const [key, items] of Object.entries(choices)) {
    if (key in data && !items.some(item => item.value === data[key] && !('disabled' in item && item.disabled))) {
      throw new Error('未知的设置值，请检查 ' + key + '。');
    }
  }
  if (!providerOf(data.service) || (servicesType.bilingualOnly(data.service) && (data.display ?? current.display) === 0)) {
    throw new Error('翻译服务与阅读模式不兼容，请检查配置。');
  }
  if (toggles.some(key => key in data && typeof data[key] !== 'boolean')) throw new Error('开关的值必须是 true 或 false。');
  const n = data.maxConcurrentTranslations;
  if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 100)) throw new Error('最大并发数必须是 1 至 100 的整数。');
  if ('sourceLanguages' in data && (!Array.isArray(data.sourceLanguages) ||
      data.sourceLanguages.some((code: unknown) => !options.to.some(item => item.value === code)))) {
    throw new Error('原文语言列表有误，请检查配置。');
  }
  if ('autoTranslateDomains' in data && (!Array.isArray(data.autoTranslateDomains) ||
      data.autoTranslateDomains.some((site: unknown) => typeof site !== 'string' || !site || getDomainKey(site) !== site))) {
    throw new Error('自动翻译的网站列表有误，请检查域名。');
  }
  if ('customHotkey' in data && typeof data.customHotkey !== 'string' ||
      (data.hotkey ?? current.hotkey) === 'custom' && !parseHotkey(data.customHotkey ?? current.customHotkey).isValid) {
    throw new Error('自定义快捷键无效，请检查按键组合。');
  }
  return Object.fromEntries(keys.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
}
