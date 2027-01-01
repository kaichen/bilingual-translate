// 只读开放分区，列出每个来源的整数计数和全部资源门槛。
import { baseline, development, evaluate, production } from '../language/evaluate.mjs';
import { suites } from '../language/v2/banks.mjs';
import { gates, rank, select } from './gates.mjs';
import { compose, load, resources } from './pipeline.mjs';
import { cut, editor, office, players } from './validation.mjs';
import { variants } from './variants.mjs';

export function study(rows, runner, reference) {
    const {report, outcomes} = evaluate(rows, runner, reference);
    return {outcomes, total: {...report.total, p99Us: report.latencyUs.p99}, suites: report.suites};
}

export function size(data) {
    return Object.values(data).reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    const names = args.filter(name => !['--diagnostics', '--qt'].includes(name));
    const sets = {...await suites(), legacy: development()};
    if (args.includes('--diagnostics')) Object.assign(sets, {editor: editor(), office: office()});
    if (args.includes('--qt')) Object.assign(sets, {players: players(), cut: cut()});
    const initial = baseline(await production('utils/common.ts'));
    const reference = {}, base = {}, candidates = {};
    for (const [key, rows] of Object.entries(sets)) {
        const {outcomes, total} = study(rows, initial);
        base[key] = total;
        reference[key] = outcomes;
    }
    for (const name of names.length ? names : Object.keys(variants)) {
        if (!Object.hasOwn(variants, name)) throw new Error('未知候选 ' + name);
        const options = variants[name], data = resources(options);
        const runner = compose(load(data), options), scores = {}, bytes = size(data);
        for (const [source, rows] of Object.entries(sets)) {
            const {total, suites} = study(rows, runner, reference[source]);
            scores[source] = total;
            const fixed = source === 'legacy' ?
                ['boundary', 'inline', 'split'].reduce((n, key) => n + suites[key].correct, 0) : undefined;
            console.log(JSON.stringify({name, source, total, fixed,
                gates: gates(total, base[source], bytes, total.p99Us)}));
        }
        candidates[name] = rank(scores, base, bytes);
    }
    console.log(JSON.stringify({candidates, winner: select(candidates)}));
}
