// 离线短句对照，支持注入同一份线性模型，避免重复加载权重。
import { linearClassifier } from '../linear.mjs';
import { compactClassifier } from '../../compact.mjs';
import { makeModel } from './model.mjs';
import { evidence } from '../../search/evidence.mjs';

const common = {coherent:true, coherentMin:100, scriptBias:true, alpha:true, openLimit:1.5,
    adaptive:true, hanGap:5};
const options = {
    safe7: {...common, shortGap:7, shortSourceGap:3.5},
    safe8: {...common, shortGap:8, shortSourceGap:4},
};

export function makeShortModel(linear, tiny, name = 'safe7') {
    if (name === 'safe7' || name === 'safe8') return makeModel(linear, undefined, options[name]);
    if (name !== 'nn' || !tiny) throw new Error('未知候选或缺少网络');
    const conservative = makeModel(linear, undefined, options.safe8);
    const aggressive = makeModel(linear, undefined, {...common, shortGap:2, shortSourceGap:1, hanGap:2});
    return {
        identify(input) { return conservative.identify(input); },
        predict(input) {
            const first = conservative.predict(input);
            if ((input.text.match(/\p{L}/gu) ?? []).length >= 60) return first;
            const second = aggressive.predict(input), ranges = [];
            let calls = 0;
            for (const range of first.ranges) {
                const [start, end] = range;
                if (second.ranges.some(([a,b]) => a < end && b > start)) { ranges.push(range); continue; }
                const text = evidence(input.text.slice(start, end));
                const local = input.slots?.find(s => s.start <= start && s.end >= end)?.lang ??
                    input.hints?.find(h => h.start <= start && h.end >= end)?.lang ?? input.local;
                const primary = linear(text, input.page, local), check = tiny(text, input.page, local);
                calls += check.nn;
                const ranked = Array.from(check.scores ?? []).sort((a,b) => b-a);
                if (!primary.lang || check.lang !== primary.lang || ranked.length < 2 || ranked[0] - ranked[1] < 6) ranges.push(range);
            }
            return {ranges, nn:first.nn + calls};
        },
    };
}

export function create(api, name = 'safe7', dependencies = {}) {
    if (!['safe7', 'safe8', 'nn'].includes(name)) throw new Error('未知候选');
    const linear = dependencies.linear ?? linearClassifier('domain');
    const tiny = name === 'nn' ? (dependencies.tiny ?? compactClassifier('tiny')) : undefined;
    return makeShortModel(linear, tiny, name);
}
