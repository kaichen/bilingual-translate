import { describe, expect, it } from 'vitest';
import { Config } from '../entrypoints/config/model';
import { exportPreferences, importPreferences } from '../entrypoints/config/transfer';
import { services } from '../entrypoints/config/option';
import { validateConfig } from '../entrypoints/config/config-check';

describe('偏好迁移', () => {
  const current = new Config({
    token: { deepseek: 'fake-credential' }, proxy: { deepseek: 'https://proxy.test/private' },
    count: 42, style: 5, user_role: { deepseek: 'private template' }, autoTranslateDomains: ['example.test'],
  });

  it('只导出已列明的偏好，导入旧版配置时保留本机凭据、地址和计数', () => {
    const json = exportPreferences(current);
    expect(json).not.toMatch(/fake-credential|private|localhost|token|proxy|count|user_role/);
    const old = { ...JSON.parse(json), to: 'ja', token: {}, proxy: { deepseek: 'https://another.test' }, count: 0 };
    const patch = importPreferences(JSON.stringify(old), current);
    expect(new Config({ ...current, ...patch })).toMatchObject({
      to: 'ja', style: 5, proxy: current.proxy, token: current.token, count: 42, autoTranslateDomains: ['example.test'],
    });
  });

  it('拒绝无效的字段和模式组合，不改动当前偏好', () => {
    for (const bad of [{ service: services.google, display: 0 }, { maxConcurrentTranslations: 4.5 },
      { autoTranslate: 'false' }, { autoTranslateDomains: ['not a site'] }, { sourceLanguages: 'en' }]) {
      expect(() => importPreferences(JSON.stringify({ ...current, ...bad }), current)).toThrow();
    }
    expect(current.display).toBe(1);
    expect(current.autoTranslate).toBe(false);
  });

  it('自定义接口缺少必要参数时不允许启动翻译', () => {
    const c = new Config({ service: services.custom, token: { custom: 'demo' }, model: { custom: 'model' } });
    expect(validateConfig({ ...c, custom: 'invalid' }).valid).toBe(false);
    expect(validateConfig({ ...c, user_role: { custom: 'translate' } }).valid).toBe(false);
    expect(validateConfig(c).valid).toBe(true);
  });
});
