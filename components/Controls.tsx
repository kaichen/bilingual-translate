import type { ComponentChildren } from 'preact';
import { options } from '@/entrypoints/config/option';
import { servicesType } from '@/entrypoints/providers/registry';
import type { Preferences } from './preferences';

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor"
    stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75">
    <use href={'/ui.svg#' + name} width={size} height={size} />
  </svg>;
}

export function Brand() {
  return <div className="brand"><img width="24" height="24" src="/icon/48.png" alt="" />双语翻译</div>;
}

export function Switch({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void;
}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} className="switch"
    disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}

type Choice = { value: string | number; label: string; disabled?: boolean };

export function Select({ label, value, items, onChange, disabled, children }: {
  label: string; value: string | number; items: Choice[]; onChange: (v: string) => void;
  disabled?: boolean; children?: ComponentChildren;
}) {
  return <span className="select">
    {children}
    <select aria-label={label} value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      {items.map(item => <option key={item.value} value={item.value} disabled={item.disabled}>{item.label}</option>)}
    </select>
    <Icon name="ChevronDown" size={15} />
  </span>;
}

export function ServiceSelect({ config, save }: Preferences) {
  const items = options.services.map(item => config.display === 0 && servicesType.bilingualOnly(item.value)
    ? { ...item, label: item.label + '（仅双语）', disabled: true } : item);
  return <Select label="翻译服务" value={config.service} items={items} onChange={service => save({ service })} />;
}

export function ReadingMode({ config, save }: Preferences) {
  return <div className="segment" role="group" aria-label="阅读模式">
    {['双语对照', '仅译文'].map((label, index) => {
      const display = 1 - index;
      const disabled = display === 0 && servicesType.bilingualOnly(config.service);
      return <button key={display} type="button" aria-pressed={config.display === display} disabled={disabled}
        title={disabled ? '当前服务仅支持双语对照' : undefined} onClick={() => save({ display })}>
        <Icon name={display ? 'Rows2' : 'AlignLeft'} size={16} />{label}
      </button>;
    })}
  </div>;
}

export function SourceLanguages({ config, save }: Preferences) {
  const selected = config.sourceLanguages;
  return <div className="sources" role="group" aria-label="原文语言">
    <button type="button" aria-pressed={!selected.length} onClick={() => save({ sourceLanguages: [] })}>自动检测</button>
    {options.to.filter(item => item.value !== config.to).map(({ value, label }) => {
      const checked = selected.includes(value);
      return <button type="button" key={value} aria-pressed={checked}
        onClick={() => save({ sourceLanguages: checked ? selected.filter(code => code !== value) : [...selected, value] })}>
        {checked && <Icon name="Check" size={14} />}{label}
      </button>;
    })}
  </div>;
}
