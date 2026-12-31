import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Icon, ReadingMode, Select, SourceLanguages, Switch } from '@/components/Controls';
import CustomHotkeyInput from '@/components/CustomHotkeyInput';
import { languageName, serviceName, type Preferences } from '@/components/preferences';
import { options } from '../config/option';
import { servicesType, subtitleServiceOf } from '../providers/registry';

export function Row({ label, description, children }: {
  label: string; description?: ComponentChildren; children: ComponentChildren;
}) {
  return <div className="row"><div><h3>{label}</h3>{description && <p>{description}</p>}</div>{children}</div>;
}

const sample: Record<string, string> = {
  en: 'A single tree can tell us where the light comes from.',
  'zh-Hans': '一棵树就能告诉我们，光从哪里来。',
  ja: '一本の木を見れば、光がどこから来るのかわかる。',
  ko: '나무 한 그루만 보아도 빛이 어디서 오는지 알 수 있다.',
  fr: 'Un seul arbre peut nous dire d’où vient la lumière.',
  ru: 'Даже одно дерево может подсказать, откуда падает свет.',
};

export function Reading(prefs: Preferences) {
  const { config, save } = prefs;
  const source = config.sourceLanguages[0] || (config.to === 'en' ? 'zh-Hans' : 'en');
  const style = options.styles.find(item => item.value === config.style);
  return <>
    <section>
      <h2>语言</h2>
      <Row label="目标语言" description="网页和视频字幕都翻译为这门语言。">
        <Select label="目标语言" items={options.to} value={config.to} onChange={to => save({ to })} />
      </Row>
      <div className="field"><h3>原文语言</h3><p>选择一种或多种语言，只翻译选中的内容。选「自动检测」可取消限制。</p>
        <SourceLanguages {...prefs} />
      </div>
    </section>
    <section>
      <h2>阅读效果</h2>
      <div className="columns">
        <div className="field"><h3>阅读模式</h3><ReadingMode {...prefs} /></div>
        {config.display === 1 && <div className="field"><h3>译文样式</h3>
          <Select label="译文样式" items={options.styles} value={config.style} onChange={style => save({ style: Number(style) })} />
        </div>}
      </div>
      {servicesType.bilingualOnly(config.service) && <p>当前服务仅支持双语对照。要使用仅译文模式，请先<a href="#service">更换翻译服务</a>。</p>}
      <div className="sample" role="group" aria-label="排版预览">
        {config.display === 1 && <div lang={source}>{sample[source]}</div>}
        <div lang={config.to}><span className={config.display === 1 ? style?.class : ''}>{sample[config.to]}</span></div>
      </div>
    </section>
    <section>
      <h2>自动翻译</h2>
      <Row label="自动翻译所有网站" description={<>下次打开网页时，将符合条件的段落交给{serviceName(config.service)}。只想翻译特定网站时，在该网站的弹窗中开启即可。</>}>
        <Switch label="自动翻译所有网站" checked={config.autoTranslate} onChange={autoTranslate => save({ autoTranslate })} />
      </Row>
      {config.autoTranslateDomains.length > 0 && <div className="domains">
        <h3>始终翻译的网站 · {config.autoTranslateDomains.length}</h3>
        {config.autoTranslate && <p>关闭「自动翻译所有网站」后，以下规则仍然生效。</p>}
        {config.autoTranslateDomains.map(item => <div key={item}>
          <Icon name="Globe" size={16} /><span>{item}</span>
          <button className="link" aria-label={'移除 ' + item} onClick={() => save({ autoTranslateDomains: config.autoTranslateDomains.filter(v => v !== item) })}>移除</button>
        </div>)}
      </div>}
    </section>
  </>;
}

export function Shortcuts({ config, save }: Preferences) {
  const [open, setOpen] = useState(false);
  const custom = config.hotkey === 'custom';
  return <>
    <section>
      <h2>触发方式</h2>
      <Row label="翻译指针所在段落" description="可选键盘、鼠标或触屏手势。">
        <Select label="段落快捷键" items={options.keys} value={config.hotkey} onChange={hotkey => {
          if (hotkey === 'custom') setOpen(true);
          else void save({ hotkey });
        }} />
      </Row>
      <Row label="自定义快捷键" description={custom ? '当前使用 ' + config.customHotkey : '也可以用组合键或功能键。'}>
        <button type="button" className="button" onClick={() => setOpen(true)}><Icon name="Keyboard" size={16} />{custom ? '编辑快捷键' : '录制快捷键'}</button>
      </Row>
      {open && <CustomHotkeyInput value={config.customHotkey} close={() => setOpen(false)}
        confirm={customHotkey => save({ hotkey: 'custom', customHotkey })} />}
    </section>
    <section><h2>阅读时</h2>
      <p>使用键盘时，按住快捷键并移动鼠标，可以连续翻译多个段落。再次在同一段落触发可收起译文。</p>
      <p>要翻译整篇文章，打开扩展弹窗或在网页上右键选择「翻译此页」。</p>
    </section>
  </>;
}

export function Input({ config, save }: Preferences) {
  const trigger = config.inputBoxTranslationTrigger;
  const target = config.inputBoxTranslationTarget;
  return <>
    <section>
      <h2>写作</h2>
      <div className="notice"><Icon name="Cloud" size={17} /> 触发后，会将当前输入框的文字发送给微软翻译。此功能独立于网页翻译服务。请勿在敏感内容中使用。</div>
      <Row label="触发按键" description="只在光标位于文本末尾时生效。">
        <Select label="触发按键" items={options.inputBoxTranslationTrigger} value={trigger}
          onChange={inputBoxTranslationTrigger => save({ inputBoxTranslationTrigger })} />
      </Row>
      <Row label="翻译为">
        <Select label="输入框目标语言" items={options.inputBoxTranslationTarget} value={target}
          onChange={inputBoxTranslationTarget => save({ inputBoxTranslationTarget })} />
      </Row>
    </section>
    <section><h2>写到一半也能继续</h2>
      <p>译文到达前继续输入，扩展会保留你的新草稿。替换完成后，可以在输入框旁撤销。密码框和标记为验证码的字段会自动跳过。</p>
    </section>
  </>;
}

export function Video({ config, save }: Preferences) {
  const service = subtitleServiceOf(config.service);
  return <>
    <section>
      <h2>双语字幕</h2>
      <Row label="翻译视频字幕" description="在播放器中打开 CC。没有可用字幕时，扩展保留原生显示。">
        <Switch label="翻译视频字幕" checked={config.youtubeSubtitle} onChange={youtubeSubtitle => save({ youtubeSubtitle })} />
      </Row>
      <div className="notice"><Icon name={servicesType.isNativeAI(service) ? 'HardDrive' : 'Cloud'} size={17} />
        {' '}{service !== config.service && '当前网页服务不支持字幕。'}字幕由{serviceName(service)}{servicesType.isNativeAI(service) ? '在本机' : '在线'}翻译为{languageName(config.to)}。
        <a href="#reading">调整目标语言</a>
      </div>
    </section>
    <section>
      <h2>YouTube 配音</h2>
      <Row label="朗读字幕" description="使用浏览器语音合成。配音期间会静音原声，关闭后恢复。">
        <Switch label="朗读字幕" checked={config.youtubeDubbing} disabled={!config.youtubeSubtitle} onChange={youtubeDubbing => save({ youtubeDubbing })} />
      </Row>
      <Row label="朗读内容" description={!config.youtubeSubtitle ? '先开启视频字幕。' : !config.youtubeDubbing ? '开启朗读后可用。' : ''}>
        <Select label="朗读内容" value={config.youtubeDubbingSource} disabled={!config.youtubeSubtitle || !config.youtubeDubbing}
          items={options.youtubeDubbingSource} onChange={youtubeDubbingSource => save({ youtubeDubbingSource })} />
      </Row>
    </section>
  </>;
}

export function Appearance({ config, save }: Preferences) {
  const [invalid, setInvalid] = useState(false);
  return <>
    <section>
      <h2>界面</h2>
      <Row label="主题" description="应用于弹窗、设置页和网页内的翻译提示。">
        <Select label="主题" items={options.theme} value={config.theme} onChange={theme => save({ theme })} />
      </Row>
      <Row label="翻译动效" description="跟随系统的减少动态效果偏好。">
        <Switch label="翻译动效" checked={config.animations} onChange={animations => save({ animations })} />
      </Row>
    </section>
    <section>
      <h2>请求速度</h2>
      <Row label="最大并发数" description="所有标签页的云端请求共用此上限，默认 6 个。含字幕、输入框、拆批和重试。Chrome 本地模型独立调度。">
        <input aria-label="最大并发数" type="number" min="1" max="100" step="1" value={config.maxConcurrentTranslations}
          onChange={e => {
            const n = e.currentTarget.valueAsNumber;
            const valid = Number.isInteger(n) && n >= 1 && n <= 100;
            setInvalid(!valid);
            if (valid) void save({ maxConcurrentTranslations: n });
            else e.currentTarget.value = String(config.maxConcurrentTranslations);
          }} />
      </Row>
      {invalid && <p role="alert" className="notice warn">请输入 1 至 100 的整数，已保留上次设置。</p>}
      <p>重复阅读同一网页时，可以<a href="#data">启用翻译缓存</a>来减少请求。</p>
    </section>
  </>;
}
