import type { RequestPriority, TranslationPurpose } from '../../utils/messages';

// 保持前端供料窗口、后台 RPC 上限与 Offscreen 槽位一致。
export function workerCount(cores = globalThis.navigator?.hardwareConcurrency ?? 2) {
    return Math.min(3, Math.max(1, Math.floor(cores / 2)));
}

export function decodeBeam(text: string, purpose: TranslationPurpose, priority?: RequestPriority) {
    if (priority === 'current' || priority === 'interactive' || purpose === 'test' || purpose === 'input') return 2;
    return purpose === 'subtitle' || text.length <= 80 ? 1 : 2;
}
