import { candidates as prior, create as base } from '../language-v6/pipeline.mjs';
import { contextual, reader } from './context.mjs';

export { resources } from '../language-v6/pipeline.mjs';

const authors = prior.authors;
const agree = {...authors, contextMode: 'agree'};
const pair = {...authors, contextMode: 'pair'};
const fallback = {...authors, contextMode: 'fallback'};
const lead = {...authors, contextMode: 'lead'};
export const candidates = {lead, agree, pair, fallback, authors};

export function create(data, options) {
    const original = base(data, options);
    if (!options.contextMode) return original;
    const read = reader(data, options);
    return {predict(input) {
        return contextual(input, original.predict(input), read, options.contextMode);
    }};
}
