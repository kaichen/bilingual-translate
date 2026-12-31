import type { ProviderTask } from '../request';

export function commonMsgTemplate(route: ProviderTask['route'], origin: string, extraSystem: string, temperature?: number) {
    const system = extraSystem ? route.system + '\n' + extraSystem : route.system;
    // 回调插值避免把原文中的 $&、$$ 等当作替换指令，也不再解释原文内的模板标记。
    const user = route.user.replace(/{{(to|origin)}}/g, (_, key) => key === 'to' ? route.to : origin);
    return JSON.stringify({
        model: route.model,
        temperature,
        messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
        ],
    });
}
