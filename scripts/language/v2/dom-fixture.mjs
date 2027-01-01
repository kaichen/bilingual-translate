import { Window } from 'happy-dom';
import { production } from '../evaluate.mjs';

export async function withDom(fn) {
    const window = new Window({ url: 'https://example.org/languages' });
    const saved = new Map();
    try {
        for (const key of ['window', 'document', 'Node', 'Element', 'Text', 'HTMLElement', 'HTMLAnchorElement',
            'location', 'NodeFilter', 'getComputedStyle']) {
            saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            const value = key === 'getComputedStyle' ? window.getComputedStyle.bind(window) : window[key];
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        const segments = await production('main/segments.ts');
        const dom = await production('main/dom.ts');
        return await fn({ ...segments, ...dom });
    } finally {
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
        await window.happyDOM.close();
    }
}

export function elementTarget(host) {
    return { kind: 'element', element: host, host, anchor: host, nodes: [host] };
}
