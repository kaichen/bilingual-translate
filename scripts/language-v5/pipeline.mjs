import { candidates as previous } from '../language-v4/pipeline.mjs';
export { create, resources } from '../language-v4/pipeline.mjs';

// E 的已提交方案只作开放对照。失败轮次不能原样再次送测。
export const candidates = {imprints: previous.imprints};
