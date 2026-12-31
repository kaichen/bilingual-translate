import { batchProvider } from '../batch';

export const GOOGLE_BATCH_MAX_ITEMS = 15;
export const GOOGLE_BATCH_MAX_CHARS = 1200;
const separator = '⟪BT_SEP⟫';

export default batchProvider({
    size: GOOGLE_BATCH_MAX_ITEMS, chars: GOOGLE_BATCH_MAX_CHARS, delay: 25,
    single: text => text.includes(separator),
    async send({ route }, texts) {
        const params = new URLSearchParams({
            client: 'gtx', sl: 'auto', tl: route.to, dt: 't', strip: '1', nonced: '1',
            q: texts.join('\n' + separator + '\n'),
        });
        const resp = await fetch('https://translate.googleapis.com/translate_a/single?' + params);
        if (!resp.ok) throw new Error(`翻译失败: ${resp.status} ${resp.statusText}`);
        const output = (await resp.json())[0].map((part: string[]) => part[0]).join('');
        return texts.length === 1 ? [output] : output.split(/\s*⟪BT_SEP⟫\s*/);
    },
});
