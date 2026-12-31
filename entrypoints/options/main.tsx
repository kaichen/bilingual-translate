import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Brand, Icon, Select } from '@/components/Controls';
import { usePreferences } from '@/components/preferences';
import { Reading, Shortcuts, Input, Video, Appearance } from './Sections';
import Service from './Service';
import Data from './Data';
import '../../styles/theme.css';
import '../style.css';
import './style.css';

const pages = [
  { value: 'reading', group: '阅读', icon: 'BookOpen', label: '网页翻译', description: '选择想读的语言和排版。也可以在工具栏弹窗中随时调整。', Content: Reading },
  { value: 'service', group: '阅读', icon: 'Languages', label: '翻译服务', description: '选择翻译网页和段落的服务。切换后，已打开的网页需要重新翻译。', Content: Service },
  { value: 'shortcut', group: '翻译工具', icon: 'Keyboard', label: '段落快捷键', description: '只想读一小段时，把指针移到原文上，按一下快捷键。', Content: Shortcuts },
  { value: 'input', group: '翻译工具', icon: 'MousePointerClick', label: '输入框翻译', description: '在输入框末尾连按三次指定按键，翻译正在编辑的文字。', Content: Input },
  { value: 'video', group: '翻译工具', icon: 'Captions', label: '视频字幕', description: '跟随 YouTube 和 Substack 视频的原生字幕，在下方显示译文。', Content: Video },
  { value: 'appearance', group: '扩展', icon: 'Palette', label: '外观与性能', description: '调整扩展界面、译文动效和请求速度。', Content: Appearance },
  { value: 'data', group: '扩展', icon: 'Database', label: '数据管理', description: '管理本站缓存和本机偏好。设置保存在当前浏览器的扩展存储中。', Content: Data },
];

function App() {
  const prefs = usePreferences();
  const [section, setSection] = useState(location.hash.slice(1));
  const { value, label, description, icon, Content } = pages.find(item => item.value === section) ?? pages[0];
  useEffect(() => {
    const navigate = () => {
      setSection(location.hash.slice(1));
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  useEffect(() => { document.title = label + ' · 双语翻译设置'; }, [label]);

  return <div className="layout">
    <aside>
      <div className="title"><Brand />设置</div>
      <nav aria-label="设置分类">
        {[...new Set(pages.map(item => item.group))].map(group => <div className="nav-group" key={group}>
          <h2>{group}</h2>
          {pages.filter(item => item.group === group).map(item =>
            <a key={item.value} href={'#' + item.value} aria-current={value === item.value ? 'page' : undefined}>
              <Icon name={item.icon} size={17} />{item.label}{item.value === value && <Icon name="ChevronRight" size={15} />}
            </a>)}
        </div>)}
      </nav>
      <Select label="设置分类" value={value} items={pages} onChange={next => { location.hash = next; }} />
      <small>v{process.env.APP_VERSION}</small>
    </aside>
    <main>
      <header>
        <div className="heading"><Icon name={icon} size={23} /><h1>{label}</h1>
          {!prefs.error && (value !== 'service' || prefs.saving) && <span className="saved" role="status">
            <Icon name={prefs.saving ? 'LoaderCircle' : 'Check'} size={15} />
            {prefs.ready ? prefs.saving ? '正在保存' : '已自动保存' : '正在读取'}
          </span>}
        </div>
        <p>{description}</p>
      </header>
      {prefs.error && <div className="notice error" role="alert">{prefs.error}</div>}
      {prefs.ready && <Content key={value === 'service' ? value + prefs.config.service : value} {...prefs} />}
    </main>
  </div>;
}

render(<App />, document.getElementById('app')!);
