import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LANGS } from '../language/search/code.mjs';
import { hash } from '../language/v2/banks.mjs';
import { ROOT } from './validation.mjs';
import { documents } from './latin-training.mjs';
import { identifier, supported } from './identifiers.mjs';

const counts = LANGS.map(() => 0);
for await (const {lang, text} of documents(true)) {
    if (!identifier(text)) continue;
    const i = LANGS.indexOf(lang);
    assert.ok(i >= 0);
    counts[i]++;
}
const bytes = Buffer.alloc(counts.length * 2);
counts.forEach((n, i) => bytes.writeUInt16LE(n, 2 * i));
const path = resolve(ROOT, 'identifiers.bin');
if (process.argv.includes('--check')) assert.deepEqual(bytes, readFileSync(path));
else writeFileSync(path, bytes);
console.log({counts, supported: [...supported(bytes)], bytes: bytes.length, sha256: hash(bytes)});
