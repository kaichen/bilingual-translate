import { useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { parseHotkey, validateHotkeyConflicts } from './hotkey';
import { Icon } from './Controls';

export default function CustomHotkeyInput({ value, close, confirm }: {
  value: string; close: () => void; confirm: (key: string) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState(value);
  const [recording, setRecording] = useState(false);
  const parsed = parseHotkey(key);
  const conflict = parsed.isValid ? validateHotkeyConflicts(parsed).conflictDescription : '';
  useEffect(() => {
    const node = modal.current!;
    node.showModal();
    return () => node.close();
  }, []);

  function capture(event: JSX.TargetedKeyboardEvent<HTMLButtonElement>) {
    if (!recording || event.isComposing || event.repeat) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      setRecording(false);
      return;
    }
    event.preventDefault();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
    const modifiers = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta'];
    const main = event.code.startsWith('Key') ? event.code.slice(3) : event.key === ' ' ? 'Space' : event.key;
    setKey([...modifiers.filter(Boolean), main].join('+'));
    setRecording(false);
  }

  function wrapFocus(event: JSX.TargetedKeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return;
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  return <dialog ref={modal} aria-labelledby="key-title" onKeyDown={wrapFocus} onClose={close}>
    <div className="dialog-title"><h2 id="key-title">自定义快捷键</h2>
      <button type="button" className="icon-button" aria-label="关闭" onClick={() => modal.current?.close()}><Icon name="X" /></button>
    </div>
    <p className="muted">点击下方区域，再按组合键。Esc 取消，Tab 移出录制区。暂不支持 Command。</p>
    <button type="button" className="record-key" onKeyDown={capture} onBlur={() => setRecording(false)}
      aria-pressed={recording} onClick={() => setRecording(true)} aria-label="录制快捷键">
      <Icon name="Keyboard" size={20} />
      {recording ? '请按下快捷键…' : parsed.displayName || key || '开始录制'}
    </button>
    <div role="status">{key && !parsed.isValid && <p className="notice error">{parsed.errorMessage}</p>}
      {conflict && <p className="notice warn">{conflict}</p>}</div>
    <div className="presets">{['Alt+T', 'Alt+Q', 'Alt+D', 'F9', 'F10'].map(item =>
      <button key={item} type="button" aria-pressed={key === item} onClick={() => setKey(item)}>{item}</button>)}</div>
    <div className="actions">
      <button type="button" className="button" onClick={() => modal.current?.close()}>取消</button>
      <button type="button" className="button primary" disabled={!parsed.isValid || recording}
        onClick={() => { confirm(key); modal.current?.close(); }}>使用此快捷键</button>
    </div>
  </dialog>;
}
