import { config } from '@/entrypoints/config/config';
import { throttle } from '@/entrypoints/utils/common';

function showMessage(message: string, type: 'success' | 'error') {
    const toast = document.createElement('div');
    toast.className = 'bilingual-translate-toast ' + type;
    toast.dataset.btTipTheme = config.theme;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.translate = false;
    toast.textContent = message;
    document.querySelector('.bilingual-translate-toast')?.remove();
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), type === 'error' ? 5200 : 3200);
}

export const sendErrorMessage = throttle((message: string) => showMessage(message, 'error'), 1000);
export const sendSuccessMessage = throttle((message: string) => showMessage(message, 'success'), 1000);
