import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('./', import.meta.url));
const workspace = fileURLToPath(new URL('../../../../', import.meta.url));
const layout = 'research/rolling-nullifiers/v2-pets-upgrade/bench/';
const backup = 'tmp/pot17-dev-complete.ptau';
const ptauHash = '43381391a7bf78bcf035106c073966edbe3522f4207b053c11f79a01f5a6a77f';

async function digest(path) {
  const state = createHash('sha256');
  for await (const chunk of createReadStream(path)) state.update(chunk);
  return state.digest('hex');
}

function list(prefix = '') {
  return readdirSync(join(base, prefix), { withFileTypes: true }).flatMap(item => {
    const rel = prefix + item.name;
    if (rel === 'run-cache' || rel === 'SHA256SUMS') return [];
    if (item.isDirectory()) return list(rel + '/');
    assert(item.isFile(), rel);
    return [rel];
  });
}

const files = list().sort();
const pinned = JSON.parse(readFileSync(join(base, 'PINNED-INPUTS.json'), 'utf8'));
assert.equal(pinned.length, 14);
assert.equal(new Set(pinned.map(x => x.path)).size, pinned.length);
assert(pinned.some(row => row.path === backup && row.sha256 === ptauHash));
for (const row of pinned) {
  assert((row.path === backup || row.path.startsWith(layout)) && !row.path.includes('..') && !row.path.includes('\\'));
  assert(/^[a-f0-9]{64}$/.test(row.sha256));
  assert.equal(await digest(join(workspace, row.path)), row.sha256, row.path);
}

if (process.argv.length === 3 && process.argv[2] === '--write') {
  const entries = [];
  for (const file of files) entries.push((await digest(join(base, file))) + '  ' + file);
  writeFileSync(join(base, 'SHA256SUMS'), entries.join('\n') + '\n');
}
const entries = readFileSync(join(base, 'SHA256SUMS'), 'utf8').trimEnd().split('\n').map(line => {
  const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
  assert(match, 'invalid hash entry');
  return { digest: match[1], file: match[2] };
});
assert.deepEqual(entries.map(entry => entry.file), files);
for (const entry of entries) assert.equal(await digest(join(base, entry.file)), entry.digest, entry.file);
console.log('Verified', files.length, 'v4 artifacts and', pinned.length, 'explicit read-only inputs.');
