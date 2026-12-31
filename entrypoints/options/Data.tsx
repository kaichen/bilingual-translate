import { useEffect, useState } from 'preact/hooks';
import { storage } from '@wxt-dev/storage';
import { Icon, Switch } from '@/components/Controls';
import { languageName, serviceName, type Preferences } from '@/components/preferences';
import { exportPreferences, importPreferences } from '../config/transfer';
import { Config } from '../config/model';
import { Row } from './Sections';

export default function Data({ config, save }: Preferences) {
  const [count, setCount] = useState(0);
  const [mode, setMode] = useState('');
  const [text, setText] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Partial<Config>>();
  useEffect(() => {
    void storage.getItem<number>('local:translationCount').then(n => setCount(n ?? 0));
    return storage.watch<number>('local:translationCount', n => setCount(n ?? 0));
  }, []);

  function show(next: string) {
    setMode(next);
    setText(next === 'export' ? exportPreferences(config) : '');
    setResult('');
    setError('');
    setPreview(undefined);
  }

  function check() {
    try {
      setPreview(importPreferences(text, config));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function apply() {
    if (preview && await save(preview)) {
      show('');
      setResult('偏好已导入。本机的令牌、接口、模型和提示词保持不变。');
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setError('');
      setResult('已复制偏好配置');
    } catch {
      setError('无法写入剪贴板，请选中文本后手动复制。');
    }
  }

  const next = preview && new Config({ ...config, ...preview });
  return <>
    <section>
      <h2>翻译缓存</h2>
      <Row label="在扩展内缓存译文" description="按网站来源隔离，译文最多复用 24 小时。关闭后停止读写。输入框、服务测试和无痕页面不使用此缓存。">
        <Switch label="在扩展内缓存译文" checked={config.useCache} onChange={useCache => save({ useCache })} />
      </Row>
      <p>打开目标网站，点击弹窗底部的「清除本站缓存」，也会清除旧版本留在该网站的缓存。</p>
      <p>累计翻译请求 <strong>{(config.count + count).toLocaleString()}</strong> 次</p>
    </section>
    <section>
      <h2>迁移偏好</h2>
      <p>包括语言、阅读模式、翻译服务、快捷键和自动翻译网站列表。导入和导出均跳过令牌、接口地址、代理、模型、提示词和计数。</p>
      <div className="actions">
        <button className="button" aria-pressed={mode === 'export'} onClick={() => show('export')}><Icon name="Download" size={16} />导出偏好</button>
        <button className="button" aria-pressed={mode === 'import'} onClick={() => show('import')}><Icon name="Upload" size={16} />导入偏好</button>
      </div>
      {mode && <div className="field">
        <label for="transfer">{mode === 'export' ? '导出预览 · 分享前请检查网站列表' : '粘贴 JSON 配置'}</label>
        <textarea id="transfer" rows={7} spellcheck={false} readOnly={mode === 'export'} value={text}
          onInput={e => { setText(e.currentTarget.value); setPreview(undefined); setError(''); }} />
        {next && <div className="notice warn">
          <strong>将更新 {Object.keys(preview!).length} 项偏好</strong>
          <div>{serviceName(next.service)} · 译为{languageName(next.to)} · {next.display ? '双语对照' : '仅译文'}</div>
          <div>{next.autoTranslate ? '所有网站都将自动翻译' : next.autoTranslateDomains.length + ' 个网站自动翻译'}，字幕翻译{next.youtubeSubtitle ? '开启' : '关闭'}，输入框翻译{next.inputBoxTranslationTrigger === 'disabled' ? '关闭' : '开启'}。</div>
        </div>}
        {error && <div className="notice error" role="alert">{error}</div>}
        <div className="actions">
          <button className="button" onClick={() => show('')}>{mode === 'export' ? '关闭' : '取消'}</button>
          {mode === 'export'
            ? <button className="button primary" onClick={copy}>复制 JSON</button>
            : <button className="button primary" disabled={!text.trim()} onClick={preview ? apply : check}>{preview ? '确认导入' : '预览更改'}</button>}
        </div>
      </div>}
      {result && <p className="notice success" role="status">{result}</p>}
    </section>
  </>;
}
