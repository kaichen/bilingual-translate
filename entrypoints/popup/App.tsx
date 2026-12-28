import browser from 'webextension-polyfill';
import { Brand, Icon } from '../../components/Controls';
import Main from '../../components/Main';
import { usePreferences } from '../../components/preferences';

export default function App() {
  const prefs = usePreferences();
  return <>
    <header>
      <Brand />
      <button type="button" className="icon-button" aria-label="打开设置" title="打开设置"
        onClick={() => browser.runtime.openOptionsPage()}><Icon name="Settings" /></button>
    </header>
    <main>
      {prefs.error && <p className="notice error" role="alert">{prefs.error}</p>}
      {prefs.ready ? <Main {...prefs} /> : !prefs.error && <p role="status">正在读取设置…</p>}
    </main>
  </>;
}
