import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import { options } from '@/entrypoints/config/option';
import { validateConfig } from '@/entrypoints/config/config-check';
import { localModelSettings, nativeSettings, servicesType, subtitleServiceOf } from '@/entrypoints/providers/registry';
import type { ChromeAIStatus } from '@/entrypoints/providers/chrome-ai-types';
import type { BackgroundMessage, ContentMessage, ContextMenuTranslateResponse, LocalModelStatusResponse, PageState } from '@/entrypoints/utils/messages';
import { languageName, serviceName, type Preferences } from './preferences';
import { Icon, ReadingMode, Select, ServiceSelect, SourceLanguages, Switch } from './Controls';
import './Main.css';

const subtitleLabels = {
  cc: '请先打开 CC', waiting: '等待字幕', translating: '正在翻译', translated: '双语显示',
  original: '仅显示原文', failed: '翻译失败，已保留原文',
};

function settings(section: string) {
  return browser.tabs.create({ url: browser.runtime.getURL('options.html') + '#' + section });
}

function usePage() {
  const tab = useRef<number>();
  const [page, setPage] = useState<PageState | null>();
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const asking = useRef(0);

  async function message<T>(msg: ContentMessage): Promise<T> {
    if (!tab.current) tab.current = (await browser.tabs.query({ active: true, currentWindow: true }))[0]?.id;
    if (!tab.current) throw new Error('无法获取网页');
    return browser.tabs.sendMessage(tab.current, msg) as Promise<T>;
  }

  async function refresh() {
    const id = ++asking.current;
    const next = await message<PageState>({ type: 'getPageState' }).catch(() => null);
    if (id === asking.current) setPage(next?.domain != null ? next : null);
  }

  useLayoutEffect(() => {
    void refresh();
    const interval = setInterval(refresh, 650);
    return () => clearInterval(interval);
  }, []);

  async function run(action: 'fullPage' | 'restore' | 'retry') {
    setSending(true);
    setError('');
    try {
      const res = await message<ContextMenuTranslateResponse>({ type: 'contextMenuTranslate', action });
      if (res?.status !== 'success') setError(res?.reason || '暂时无法翻译，请刷新网页后重试。');
    } catch {
      setError('无法连接此页，请刷新网页后重试。');
    } finally {
      await refresh();
      setSending(false);
    }
  }
  return { page, error, sending, run, message, refresh };
}

function useModelStatus({ config }: Preferences) {
  const [status, setStatus] = useState<ChromeAIStatus['availability']>();
  const onDevice = servicesType.isOnDevice(config.service);
  const localModel = servicesType.isLocalModel(config.service);
  const key = JSON.stringify([config.service, localModel ? localModelSettings(config) : nativeSettings(config)]);
  useEffect(() => {
    setStatus(undefined);
    if (!onDevice) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const message: BackgroundMessage = localModel
        ? { type: 'getLocalModelStatus', settings: localModelSettings(config) }
        : { type: 'getChromeAIStatus', settings: nativeSettings(config) };
      const result = await browser.runtime.sendMessage(message).catch(() => null) as ChromeAIStatus | LocalModelStatusResponse | null;
      if (cancelled) return;
      const availability = result && 'availability' in result ? result.availability : 'unavailable';
      setStatus(availability);
      if (availability === 'downloading') timer = setTimeout(check, 1500);
    };
    void check();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [onDevice, localModel, key]);
  return onDevice ? status : 'available';
}

export default function Main(prefs: Preferences) {
  const { config, save } = prefs;
  const { page, error, sending, run, message, refresh } = usePage();
  const model = useModelStatus(prefs);
  const dialog = useRef<HTMLDialogElement>(null);
  const [cacheResult, setCacheResult] = useState('');
  const [changed, setChanged] = useState(false);
  const [restored, setRestored] = useState(false);
  const [empty, setEmpty] = useState(false);
  const domain = page?.domain ?? '';
  const automatic = config.autoTranslateDomains.includes(domain);
  const available = validateConfig(config);
  const active = page?.active;
  const busy = page?.busy;
  const completed = page?.completed ?? 0;
  const failed = page?.failed ?? 0;
  const hasResults = active || busy || completed > 0 || failed > 0;
  const setup = !available.valid || model !== 'available';
  const subtitleService = subtitleServiceOf(config.service);
  const source = config.sourceLanguages.map(languageName);
  const keyName = config.hotkey === 'custom' ? config.customHotkey : options.keys.find(item => item.value === config.hotkey)?.label;

  async function translate() {
    setChanged(false);
    setRestored(false);
    setEmpty(true);
    await run('fullPage');
  }

  async function restore() {
    setEmpty(false);
    setChanged(false);
    await run('restore');
    setRestored(true);
  }

  async function always(enabled: boolean) {
    const list = config.autoTranslateDomains.filter(item => item !== domain);
    if (enabled) list.push(domain);
    if (await save({ autoTranslateDomains: list }) && enabled && !active) await translate();
  }

  async function clean() {
    try {
      const response = await message<ContextMenuTranslateResponse>({ type: 'clearCache' });
      if (response?.status !== 'success') throw new Error('清除失败');
      setCacheResult('本站缓存已清除');
    } catch {
      setCacheResult('清除失败，请刷新网页');
    }
    setTimeout(() => setCacheResult(''), 2400);
  }

  // 更换语言或服务时，等用户再次确认才把网页发往新服务。
  const controls: Preferences = { config, save: async patch => {
    setChanged(!!hasResults);
    setRestored(false);
    setEmpty(false);
    const saved = await save(patch);
    await refresh();
    return saved;
  } };

  let label = '翻译此页';
  let icon = 'Languages';
  let perform: () => void = translate;
  let feedback = '';
  let tone = '';
  let secondary = false;
  if (!page) {
    label = page === null ? '重新连接' : '正在连接网页…';
    icon = 'RefreshCw';
    perform = refresh;
    if (page === null) feedback = '无法连接此页。请在普通网页刷新后重试，浏览器内部页面不支持翻译。';
  } else if (busy) {
    label = '停止并还原';
    icon = 'StopCircle';
    perform = restore;
    feedback = completed ? '翻译中，已完成 ' + completed + ' 段' : '正在翻译当前可见的内容…';
  } else if (setup) {
    label = !model ? '正在检查本地模型…' : servicesType.isOnDevice(config.service) ? '设置本地模型' : '配置 ' + serviceName(config.service);
    icon = 'Settings';
    perform = () => settings('service');
    secondary = !!hasResults;
    feedback = available.reason ?? (model === 'unavailable' ? '网页翻译的本地模型暂不可用，可切换服务。'
      : model === 'downloadable' ? '请先下载所需语言的本地模型。'
      : model === 'downloading' ? (servicesType.isLocalModel(config.service) ? '正在下载本地模型。' : 'Chrome 正在下载本地模型。') : '');
    tone = 'warn';
  } else if (failed) {
    label = '重试 ' + failed + ' 段';
    icon = 'RefreshCw';
    perform = () => run('retry');
    secondary = true;
    feedback = (completed ? '已翻译 ' + completed + ' 段，' : '') + failed + ' 段失败，已保留原文。';
    tone = 'warn';
  } else if (completed) {
    feedback = '已翻译 ' + completed + ' 段' + (active ? '，滚动时继续翻译' : '');
    if (active) {
      label = '显示原文';
      icon = 'Undo2';
      perform = restore;
    } else secondary = true;
  } else if (active || empty) {
    feedback = '当前未发现需要翻译的内容。' + (active ? '滚动时会继续检查。' : '');
    if (active) {
      label = '停止自动检查';
      icon = 'StopCircle';
      perform = restore;
    }
  } else if (changed) {
    feedback = '已还原原文。点击「翻译此页」应用新设置。';
  } else if (restored && (automatic || config.autoTranslate)) {
    feedback = '本次显示原文，下次打开本站仍会自动翻译。';
  } else if (servicesType.bilingualOnly(config.service)) {
    feedback = serviceName(config.service) + '仅支持双语对照。';
  }

  return <>
    <div className="direction">
      <button type="button" className="source" aria-haspopup="dialog" aria-label={'原文语言，' + (source.join('、') || '自动检测')}
        onClick={() => dialog.current?.showModal()}>
        {source.length > 1 ? source.length + ' 种语言' : source[0] || '自动检测'}<Icon name="ChevronDown" size={15} />
      </button>
      <Icon name="ArrowRight" size={20} />
      <Select label="目标语言" value={config.to} items={options.to} onChange={to => controls.save({ to })} />
    </div>
    <dialog ref={dialog} aria-labelledby="source-title">
      <div className="dialog-title"><h2 id="source-title">原文语言</h2>
        <button className="icon-button" aria-label="关闭" onClick={() => dialog.current?.close()}><Icon name="X" /></button>
      </div>
      <p className="muted">默认自动检测。选择一种或多种语言后，只翻译选中的语言。</p>
      <SourceLanguages {...controls} />
      <div className="actions"><button type="button" className="button primary" onClick={() => dialog.current?.close()}>完成</button></div>
    </dialog>
    <ReadingMode {...prefs} />
    <div className="translate-actions">
      <button className="button primary translate" type="button" disabled={sending || page === undefined || (!!page && !model && !busy)} onClick={perform}>
        <Icon name={icon} size={19} />{label}
      </button>
      {secondary && <button className="button" type="button" onClick={restore}>显示原文</button>}
    </div>
    <div role="status" className={'feedback ' + (error ? 'warn' : tone)}>{error || feedback}</div>
    <div className="quick">
      {domain && <div className="quick-row site">
        <Icon name="Globe" />
        <div className="site-info"><span title={domain}>{domain}</span>
          {config.autoTranslate ? <button type="button" className="link" onClick={() => settings('reading')}>管理全局自动翻译</button> : <small>始终翻译此网站</small>}
        </div>
        <Switch label={'始终翻译 ' + domain} checked={automatic || config.autoTranslate}
          disabled={config.autoTranslate || (!automatic && setup)} onChange={always} />
      </div>}
      <div className="quick-row">
        <Icon name="Languages" /><span>翻译服务</span>
        <ServiceSelect {...controls} />
      </div>
      {config.display === 1 && <div className="quick-row">
        <Icon name="Highlighter" /><span>译文样式</span>
        <Select label="译文样式" value={config.style} items={options.styles} onChange={value => save({ style: Number(value) })} />
      </div>}
      {page?.subtitles && <div className="quick-row video">
        <Icon name="Captions" /><button type="button" className="subtitle-link" onClick={() => settings('video')}>
          <span>视频字幕</span>
          <small>{serviceName(subtitleService)} · {page.subtitles === 'off'
            ? servicesType.isOnDevice(subtitleService) ? '本机处理' : '在线翻译' : subtitleLabels[page.subtitles]}</small>
        </button>
        <Switch label="翻译视频字幕" checked={config.youtubeSubtitle} onChange={youtubeSubtitle => save({ youtubeSubtitle })} />
      </div>}
    </div>
    <footer>
      <button type="button" title="设置段落翻译快捷键" onClick={() => settings('shortcut')}>
        <Icon name="Keyboard" size={16} />段落翻译 <kbd>{config.hotkey === 'none' ? '已关闭' : keyName}</kbd>
      </button>
      {page && <button type="button" disabled={!!cacheResult} aria-live="polite" onClick={clean}>{cacheResult || '清除本站缓存'}</button>}
    </footer>
  </>;
}
