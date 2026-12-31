import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { storage } from '@wxt-dev/storage';
import browser from 'webextension-polyfill';
import type { BackgroundMessage } from '@/entrypoints/utils/messages';
import { Config, patchConfig } from '@/entrypoints/config/model';
import { options } from '@/entrypoints/config/option';

export type Preferences = {
  config: Config;
  save: (patch: Partial<Config>, expectedRoute?: string) => Promise<boolean>;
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
  const saved = useRef(config);

  useLayoutEffect(() => {
    const apply = (value: unknown) => {
      try {
        const next = readConfig(value);
        if (next.revision < saved.current.revision) return;
        saved.current = next;
        if (pending.current) return;
        setConfig(latest.current = next);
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

  async function save(patch: Partial<Config>, expectedRoute?: string) {
    const next = patchConfig(latest.current, patch);
    setConfig(latest.current = next);
    setError('');
    setSaving(true);
    pending.current++;
    try {
      const response = await browser.runtime.sendMessage({ type: 'savePreferences', patch, expectedRoute } satisfies BackgroundMessage) as { success: true; config: Config } | { success: false; error: string };
      if (!response?.success) {
        setError(response?.error || '保存失败，请稍后重试。');
        return false;
      }
      const result = new Config(response.config);
      if (result.revision >= saved.current.revision) saved.current = result;
      return true;
    } catch {
      setError('保存失败，请检查浏览器存储空间后重试。');
      return false;
    } finally {
      if (--pending.current === 0) {
        setConfig(latest.current = saved.current);
        setSaving(false);
      }
    }
  }

  return { config, ready, error, saving, save };
}
