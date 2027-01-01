import { useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import { Icon, Select, ServiceSelect } from '@/components/Controls';
import ChromeAISettings from '@/components/ChromeAISettings';
import TinyTranslateSettings from '@/components/TinyTranslateSettings';
import { languageName, serviceName, type Preferences } from '@/components/preferences';
import { customModelString, defaultOption } from '../config/option';
import type { Config } from '../config/model';
import { validateConfig } from '../config/config-check';
import { chromeEngineOf, localModelSettings, models, nativeSettings, servicesType, subtitleServiceOf, urls } from '../providers/registry';
import type { TranslationResponse, TranslateRequest } from '../utils/messages';
import { translationError } from '../ui/error';
import { Row } from './Sections';

export default function Service(prefs: Preferences) {
  const { config: saved, save } = prefs;
  // 地址、令牌和模型一起生效，输入过程中后台继续使用上一次明确保存的连接。
  const [draft, setDraft] = useState<{ routeId: string; patch: Partial<Config> }>();
  const [saving, setSaving] = useState(false);
  const config = { ...saved, ...draft?.patch };
  const service = config.service;
  const native = servicesType.isNativeAI(service);
  const localModel = servicesType.isLocalModel(service);
  const onDevice = servicesType.isOnDevice(service);
  const ai = servicesType.isAI(service);
  const status = validateConfig(config);
  const source = config.sourceLanguages.map(languageName).join('、') || '自动检测';
  const model = config.model[service] || '';
  const [show, setShow] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [test, setTest] = useState<{ busy?: boolean; result?: string; error?: string }>({});
  const version = useRef(0);
  const endpoint = config.proxy[service] || urls[service];
  const example = config.to === 'en' ? '我们的旅程从这里开始。' : 'Our journey begins here.';

  function change(patch: Parameters<Preferences['save']>[0]) {
    version.current++;
    setTest({});
    setShow(false);
    setModelReady(false);
    return save(patch);
  }

  function edit(field: 'token' | 'model' | 'customModel' | 'proxy' | 'system_role' | 'user_role', text: string) {
    const patch = { [field]: { [service]: text } };
    if (field !== 'system_role' && field !== 'user_role') return editConnection(patch);
    version.current++;
    setTest({});
    void save(patch);
  }

  function editConnection(patch: Partial<Config>) {
    version.current++;
    setTest({});
    setDraft(previous => ({
      routeId: previous?.routeId ?? saved.routeId,
      patch: { ...previous?.patch, ...patch },
    }));
  }

  async function commitConnection() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      if (await save(draft.patch, draft.routeId)) setDraft(current => current === draft ? undefined : current);
    } finally {
      setSaving(false);
    }
  }

  async function tryService() {
    const id = ++version.current;
    setTest({ busy: true });
    try {
      const response = await browser.runtime.sendMessage({
        type: 'translate', purpose: 'test', origin: example, service,
        routeId: config.routeId, requestId: crypto.randomUUID(),
      } satisfies TranslateRequest) as TranslationResponse;
      if (!response.success) throw new Error(response.error);
      const result = response.result;
      if (id === version.current) setTest(result?.trim() && result !== example ? { result }
        : { error: '收到的内容与原文相同或为空，请检查语言和模型设置。' });
    } catch (e) {
      if (id === version.current) setTest({ error: translationError(String(e)) });
    }
  }

  function resetTemplate() {
    if (!window.confirm('恢复当前服务的默认模板？自定义内容会被覆盖。')) return;
    void change({
      system_role: { [service]: defaultOption.system_role },
      user_role: { [service]: defaultOption.user_role },
    });
  }

  return <>
    <section>
      <h2>网页翻译引擎</h2>
      <ServiceSelect config={config} save={change} />
      <p>{onDevice ? '网页文字在设备上处理，首次使用可能需要下载模型。'
        : servicesType.useCustomUrl.has(service) ? '网页文字将发送到你指定的接口。' :
        '翻译时，网页文字将发送给' + serviceName(service) + '。'}
        {servicesType.bilingualOnly(service) && ' 仅支持双语对照，固定使用官方接口。'}
        {config.display === 0 && <> 部分服务需要<a href="#reading">切换为双语对照</a>。</>}
      </p>
      {(config.youtubeSubtitle || config.inputBoxTranslationTrigger !== 'disabled') && <p className="notice">
        {config.youtubeSubtitle && <>字幕使用{serviceName(subtitleServiceOf(service))}。<a href="#video">管理字幕</a>　</>}
        {config.inputBoxTranslationTrigger !== 'disabled' && <>输入框使用微软翻译。<a href="#input">管理输入框</a></>}
      </p>}
    </section>
    {native && <section>
      <h2>本地模型</h2>
      <Row label={source + ' → ' + languageName(config.to)} description={chromeEngineOf(service) === 'translator' && !config.sourceLanguages.length
        ? '自动检测时先准备英语。其他语言请先在网页翻译中勾选，再下载对应模型。' : undefined}>
        <a href="#reading">调整语言</a>
      </Row>
      <ChromeAISettings key={JSON.stringify(nativeSettings(config))} settings={nativeSettings(config)} onReady={setModelReady} />
    </section>}
    {localModel && <section>
      <h2>本地模型</h2>
      <TinyTranslateSettings config={saved} save={save} key={JSON.stringify(localModelSettings(config))} settings={localModelSettings(config)} onReadyChange={setModelReady} />
    </section>}
    {ai && <section key={service}>
      <h2>连接设置</h2>
      <p>接口、令牌和模型在保存连接后一起生效。请确认接收原文和凭据的地址。</p>
      {servicesType.useCustomUrl.has(service) && <label className="field">接口地址
        <input type="url" value={config.custom} placeholder={defaultOption.custom} spellcheck={false}
          onInput={e => editConnection({ custom: e.currentTarget.value.trim() })} />
      </label>}
      {servicesType.isUseToken(service) && <div className="field">
        <label for="token">API 令牌</label>
        <div className="token">
          <input id="token" type={show ? 'text' : 'password'} autoComplete="off" spellcheck={false} placeholder="粘贴 API 令牌"
            value={config.token[service] || ''} onInput={e => edit('token', e.currentTarget.value.trim())} />
          <button type="button" className="icon-button" aria-label={show ? '隐藏令牌' : '显示令牌'}
            onClick={() => setShow(!show)}><Icon name={show ? 'EyeOff' : 'Eye'} size={17} /></button>
        </div>
        <p>令牌保存在本机扩展存储中，不包含在偏好导出文件中。</p>
      </div>}
      {servicesType.isUseModel(service) && <div className="columns">
        <div className="field"><h3>模型</h3>
          <Select label="模型" items={[{ value: '', label: '请选择模型', disabled: true },
            ...(models.get(service) ?? []).map(value => ({ value, label: value }))]} value={model} onChange={value => edit('model', value)} />
        </div>
        {model === customModelString && <label className="field">自定义模型名称
          <input type="text" value={config.customModel[service] || ''} spellcheck={false} placeholder="填写完整的模型 ID"
            onInput={e => edit('customModel', e.currentTarget.value.trim())} />
        </label>}
      </div>}
      {servicesType.isUseProxy(service) && <details>
        <summary>代理地址{config.proxy[service] ? ' · 已设置' : '（可选）'}</summary>
        <label className="field">完整请求地址
          <input type="url" value={config.proxy[service] || ''} placeholder={urls[service]} spellcheck={false}
            onInput={e => edit('proxy', e.currentTarget.value.trim())} />
          <p>留空使用默认地址。代理会收到原文和令牌，请只使用可信地址。</p>
        </label>
      </details>}
      {draft && <div className="actions">
        <button type="button" className="button primary" disabled={saving} onClick={commitConnection}>
          {saving ? '正在保存…' : '保存连接'}
        </button>
        <button type="button" className="link" disabled={saving} onClick={() => setDraft(undefined)}>放弃更改</button>
      </div>}
    </section>}
    <section>
      <h2>测试翻译</h2>
      {!status.valid && <div className="notice warn" role="status">{status.reason}</div>}
      {draft && <p className="notice">保存连接后即可测试。切换服务或离开此页会放弃未保存的连接。</p>}
      <p>仅使用下方例句测试{ai && endpoint && !servicesType.useCustomUrl.has(service) ? '当前接口' : serviceName(service)}，不读取网页。</p>
      <div className="sample" aria-live="polite"><div>{example}</div>{test.result && <div>{test.result}</div>}</div>
      {test.error && <div role="alert" className="notice error">{test.error}</div>}
      <button type="button" className="button primary" disabled={!!draft || !status.valid || test.busy || (onDevice && !modelReady)} onClick={tryService}>
        <Icon name="Languages" size={16} />{test.busy ? '正在测试…' : '测试翻译'}
      </button>
    </section>
    {ai && <section key={'templates-' + service}>
      <details>
        <summary>提示词模板</summary>
        <label className="field">系统消息
          <textarea rows={3} value={config.system_role[service] ?? defaultOption.system_role} onInput={e => edit('system_role', e.currentTarget.value)} />
        </label>
        <label className="field">用户消息
          <textarea rows={6} value={config.user_role[service] ?? defaultOption.user_role} onInput={e => edit('user_role', e.currentTarget.value)} />
        </label>
        <p>用 <code>{'{{origin}}'}</code> 代表原文，用 <code>{'{{to}}'}</code> 代表目标语言。</p>
        <button type="button" className="link" onClick={resetTemplate}>恢复默认模板</button>
      </details>
    </section>}
  </>;
}
