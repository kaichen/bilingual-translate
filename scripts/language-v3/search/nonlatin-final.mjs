// 32 KiB 独立非拉丁识别候选；权重由训练模型与通用频率表离线融合。
import { readFileSync } from 'node:fs';
import { create as createBase } from './nonlatin-ml.mjs';
export function create(supplied) {
    const weights = supplied ?? readFileSync('.agents/out/language-v3/search/nonlatin-fused.bin');
    const infer = createBase(weights);
    return (text, page, local) => {
        const value = infer(text, page, local);
        if (value.signed === undefined)
            return { ...value, margin: value.margin === Infinity ? 64 : value.margin };
        const han = value.lang === 'zh-Hans' || value.lang === 'ja';
        // 纯汉字缺少假名证据；保留可观察的中日分差，偏置只调整统计先验。
        const signed = value.signed + (han ? 2 : 0);
        const lang = han ? (signed >= 0 ? 'zh-Hans' : 'ja') : (signed >= 0 ? 'ru' : 'uk');
        return { ...value, signed, lang, margin: Math.abs(signed) };
    };
}
