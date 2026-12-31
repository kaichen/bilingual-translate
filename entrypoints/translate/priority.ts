import type { RequestPriority } from '../utils/messages';

// 同优先级保持顺序。每等待一秒抵消一级差距，避免正文长期饥饿。
const weights = { interactive: 0, current: 1, visible: 2, prefetch: 3 };

export function requestOrder(priority: RequestPriority) {
    return Date.now() + 1000 * (weights[priority] ?? weights.visible);
}
