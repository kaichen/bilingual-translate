import type { Caption } from './timeline';
import type { PageState } from '../../utils/messages';

let player: HTMLElement | null = null;
let overlay: HTMLElement | null = null;
let original: HTMLElement;
let translated: HTMLElement;
let status: PageState['subtitles'] = 'waiting';

export function overlayState(): PageState['subtitles'] {
    return overlay?.isConnected ? status : 'waiting';
}

export function renderSubtitleTranslation(el: HTMLElement, translation: string | null | undefined) {
    const text = translation === undefined ? '...' : translation ?? '';
    if (el.textContent !== text) el.textContent = text;
    el.style.display = translation === null ? 'none' : '';
}

export function showSubtitle(target: HTMLElement | null, cue: Caption) {
    if (!target?.isConnected) return removeOverlay();
    if (!overlay?.isConnected || player !== target) {
        removeOverlay();
        player = target;
        overlay = document.createElement('div');
        overlay.id = 'fl-youtube-subtitle';
        original = document.createElement('div');
        original.className = 'fl-youtube-subtitle-origin';
        translated = document.createElement('div');
        translated.className = 'fl-youtube-subtitle-translation';
        overlay.append(original, translated);
        target.appendChild(overlay);
    }
    target.classList.add('fl-youtube-subtitle-player');
    overlay.style.display = 'flex';
    if (original.textContent !== cue.text) original.textContent = cue.text;
    renderSubtitleTranslation(translated, cue.translation);
    status = cue.failed ? 'failed' : cue.translation === null ? 'original'
        : cue.translation === undefined ? 'translating' : 'translated';
}

export function hideOverlay() {
    if (overlay) overlay.style.display = 'none';
    player?.classList.remove('fl-youtube-subtitle-player');
    status = 'waiting';
}

export function removeOverlay() {
    hideOverlay();
    overlay?.remove();
    overlay = player = null;
}
