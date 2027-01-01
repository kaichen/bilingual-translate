import type { RequestBatchOrder, RequestPriority } from '../utils/messages';

export interface RequestOrder {
    priority: RequestPriority;
    batch: number;
    index: number;
    seq: number;
    time: number;
}

const priorityRank: Record<RequestPriority, number> = {
    interactive: 0,
    current: 1,
    visible: 2,
    prefetch: 3,
};

let seqCounter = 0;

function tierOf(order: RequestOrder): number {
    if (order.priority === 'interactive') return 0;
    if (order.priority === 'current') return 1;
    if (order.batch > 0) return 2;
    return order.priority === 'visible' ? 3 : 4;
}

export function requestOrder(priority: RequestPriority = 'visible', batchOrder?: RequestBatchOrder): RequestOrder {
    const safePriority = priorityRank[priority] !== undefined ? priority : 'visible';
    const hasBatch = (safePriority === 'visible' || safePriority === 'prefetch')
        && typeof batchOrder?.batch === 'number'
        && batchOrder.batch > 0;
    return {
        priority: safePriority,
        batch: hasBatch ? batchOrder!.batch : 0,
        index: hasBatch ? (batchOrder!.index ?? 0) : 0,
        seq: ++seqCounter,
        time: Date.now(),
    };
}

export function compareRequestOrder(a: RequestOrder, b: RequestOrder): number {
    const tierDiff = tierOf(a) - tierOf(b);
    if (tierDiff !== 0) return tierDiff;
    if (tierOf(a) === 2) {
        // 滚动批次：最近进入批次整体优先；同批次内视口先于多预译一屏，再按阅读顺序从上到下。
        if (a.batch !== b.batch) return b.batch - a.batch;
        const pDiff = priorityRank[a.priority] - priorityRank[b.priority];
        if (pDiff !== 0) return pDiff;
        if (a.index !== b.index) return a.index - b.index;
        return a.seq - b.seq;
    }
    if (a.time !== b.time) return a.time - b.time;
    return a.seq - b.seq;
}
