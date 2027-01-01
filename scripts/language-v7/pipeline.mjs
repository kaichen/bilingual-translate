import { candidates as prior, create as base } from '../language-v6/pipeline.mjs';
import { contextual, reader } from './context.mjs';

export { resources } from '../language-v6/pipeline.mjs';

const editions = prior.editions;
const agree = {...editions, contextMode: 'agree'};
const pair = {...editions, contextMode: 'pair'};
const fallback = {...editions, contextMode: 'fallback'};
const list = {...editions, contextMode: 'list'};
const roster = {...editions, contextMode: 'roster'};
const index = {...editions, contextMode: 'index'};
export const finalists = {index, roster, list, editions};
export const candidates = {...finalists, agree, pair, fallback};

export function create(data, options) {
    const original = base(data, options);
    if (!options.contextMode) return original;
    const read = reader(data, options);
    return {predict(input) {
        return contextual(input, original.predict(input), read, options.contextMode);
    }};
}
