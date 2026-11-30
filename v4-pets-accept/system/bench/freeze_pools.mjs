import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { circuit, registry } from './fixtures.mjs';
import { messageFor, nonceFor, profiles, scope, testTrace, trace } from './trace.mjs';
import { loadProofs } from '../test/support.mjs';
import { decodeStatement, messageHash, sha, wireLayout } from '../src/wire.mjs';

const directory = new URL('./proof-pools/', import.meta.url);
mkdirSync(directory, { recursive: true });
const membership = await registry();
for (const [profile, test] of [...profiles.map(name => [name, false]), ['dyadic-64', true]]) {
  const suite = circuit(profile);
  const plan = test ? testTrace() : trace(suite.width);
  const layout = wireLayout(suite.policy.tags);
  const prefix = profile + (test ? '-test' : '');
  const target = new URL(prefix + '.json.gz', directory);
  const pool = loadProofs(profile, plan, { test, fromCache: !existsSync(target) });
  const ids = new Set();
  const records = plan.proofs.map((descriptor, index) => {
    const item = pool.bodies.get(index);
    const statement = decodeStatement(item.body, suite.policy, layout, suite.vkHash, scope);
    assert.equal(statement.root, membership[descriptor.root].root);
    assert.equal(statement.msgHash, messageHash(messageFor(descriptor), nonceFor(descriptor)));
    assert(!ids.has(statement.id));
    ids.add(statement.id);
    return { ...item, body: item.body.toString('hex') };
  });
  if (!existsSync(target)) writeFileSync(target, gzipSync(JSON.stringify({ profile: prefix, records }) + '\n', { level: 9 }));
  console.log(prefix, records.length, 'unique authorized statement inputs, SHA-256',
    sha(readFileSync(target)).toString('hex'));
}
