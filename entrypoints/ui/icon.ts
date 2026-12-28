import { config } from '@/entrypoints/config/config';
import { translationError } from './error';
import { sendErrorMessage } from './tip';

const retryActions = new WeakMap<Element, () => void>();

export function retryFailedTranslations() {
  document.querySelectorAll('.bilingual-translate-retry-wrapper').forEach(wrapper => retryActions.get(wrapper)?.());
}

export function insertFailedTip(node: HTMLElement, error: string, retry: () => void, anchor?: Node) {
  const wrapper = document.createElement('span');
  wrapper.className = 'bilingual-translate-retry-wrapper';
  wrapper.dataset.btTipTheme = config.theme;
  wrapper.translate = false;
  const message = translationError(error);
  const retryAction = () => {
    if (!wrapper.isConnected) return;
    wrapper.remove();
    node.classList.remove('bilingual-translate-failure');
    retry();
  };
  retryActions.set(wrapper, retryAction);
  function button(text: string, cls: string, action: () => void) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.className = 'bilingual-translate-' + cls;
    el.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      action();
    });
    return el;
  }
  wrapper.append('翻译失败', button('重试', 'retry', retryAction), button('查看原因', 'reason', () => sendErrorMessage(message)));
  if (anchor) anchor.parentNode?.insertBefore(wrapper, anchor.nextSibling);
  else {
    node.classList.add('bilingual-translate-failure');
    node.appendChild(wrapper);
  }
}

export function insertLoadingSpinner(node: HTMLElement, anchor?: Node): HTMLElement {
  const spinner = document.createElement('span');
  spinner.className = 'bilingual-translate-loading';
  spinner.setAttribute('role', 'status');
  spinner.setAttribute('aria-label', '翻译中');
  if (!config.animations) spinner.classList.add('static');
  if (anchor) anchor.parentNode?.insertBefore(spinner, anchor.nextSibling);
  else node.appendChild(spinner);
  return spinner;
}
