import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { storage } from '@wxt-dev/storage';
import { Config, patchConfig } from '@/entrypoints/config/model';
import { options } from '@/entrypoints/config/option';

export type Preferences = {
  config: Config;
  save: (patch: Partial<Config>) => Promise<boolean>;
};

export const languageName = (code: string) => options.to.find(item => item.value === code)?.label ?? code;
export const serviceName = (code: string) => options.services.find(item => item.value === code)?.label ?? code;

function readConfig(value: unknown) {
  return new Config(typeof value === 'string' && value ? JSON.parse(value) : {});
}

// 先反馈操作，写入期间忽略自己的旧通知，避免连续编辑时控件跳回旧值。
export function usePreferences() {
  const [config, setConfig] = useState(new Config());
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef(config);
  const pending = useRef(0);

  useLayoutEffect(() => {
    const apply = (value: unknown) => {
      if (pending.current) return;
      try {
        setConfig(latest.current = readConfig(value));
        setReady(true);
      } catch {
        setError('设置格式有误，无法读取。');
      }
    };
    void storage.getItem('local:config').then(apply).catch(() => setError('无法读取设置，请重新打开。'));
    return storage.watch('local:config', apply);
  }, []);

  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = config.theme === 'auto' ? (media.matches ? 'dark' : 'light') : config.theme;
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [config.theme]);

  async function save(patch: Partial<Config>) {
    const next = patchConfig(latest.current, patch);
    setConfig(latest.current = next);
    setError('');
    setSaving(true);
    pending.current++;
    try {
      await storage.setItem('local:config', JSON.stringify(next));
      return true;
    } catch {
      setError('保存失败，请检查浏览器存储空间后重试。');
      if (latest.current === next) {
        const saved = await storage.getItem('local:config');
        if (latest.current === next) setConfig(latest.current = readConfig(saved));
      }
      return false;
    } finally {
      if (--pending.current === 0) setSaving(false);
    }
  }

  return { config, ready, error, saving, save };
}
