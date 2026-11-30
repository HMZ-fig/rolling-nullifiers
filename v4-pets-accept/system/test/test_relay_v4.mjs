import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { buildBn128 } from 'ffjavascript';
import { groth16 } from 'snarkjs';
import { circuit, makeProof, registry } from '../bench/fixtures.mjs';
import { testTrace, clockId, messageFor, nonceFor, scope } from '../bench/trace.mjs';
import { DirectDyadicVerifier } from '../src/direct_dyadic_verifier.mjs';
import { DurableStore } from '../src/durable_store.mjs';
import { RelayService, ingressPacket } from '../src/relay_service.mjs';
import { ORDER, rotationMessage, signedPacket, uint, wireLayout } from '../src/wire.mjs';
import { cache, Client, childRelay, checkFeed, credentials, expectedCode, feedKey, loadProofs, material,
  ReferenceFifo, relayConfig, tlsMaterial } from './support.mjs';

const base = mkdtempSync(join(cache, 'test-'));
const tlsDirectory = join(base, 'tls');
const tls = tlsMaterial(tlsDirectory);
const [initial, revoked] = await registry();
const roots = [initial.root, revoked.root].map(String);
assert.equal(initial.paths.length, 64);
assert(initial.paths.every(path => path.siblings.length === 20));
assert.equal(revoked.paths[0], null);
assert.equal(revoked.paths.filter(Boolean).length, 63);
const profile = 'dyadic-64';
const artifact = circuit(profile);
const layout = wireLayout(artifact.policy.tags);
const plan = testTrace();
const proofs = loadProofs(profile, plan, { test: true });
const first = material(plan.waves[0].requests[0], plan, proofs, artifact.policy);
const feedFile = path => readFileSync(join(path, 'public_feed.ndjson'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);

async function local(name, options = {}) {
  const directory = join(base, name);
  const authorization = credentials();
  const { fault, maxAdmitted, snapshotEvery } = options;
  const notes = [];
  let tick = 63;
  const config = relayConfig({ directory, profile, authorization, roots, tls, clock: () => tick, maxAdmitted,
    audit: note => notes.push(note), fault, snapshotEvery });
  const relay = new RelayService(config);
  const port = await relay.start();
  const client = new Client(port, authorization.token, tls.cert);
  return { directory, authorization, config, relay, client, notes, port, tick: value => { tick = value; },
    close: async () => { client.close(); await relay.close(); } };
}

async function immutableInspect() {
  const store = new DurableStore(join(base, 'store-inspect'), { id: 'standalone', width: 64, initialRoot: roots[0] });
  try {
    store.commit({ kind: 'rotate', seq: '0', tick: 63, root: roots[1], accepted: true, graceThrough: 66,
      digest: 'test', code: 'ROTATED' });
    const snapshot = store.inspect();
    assert(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.grace));
    assert.throws(() => { snapshot.grace.through = 1000; }, TypeError);
    assert.throws(() => { snapshot.sequence = '7'; }, TypeError);
    assert.equal(store.inspect().grace.through, 66);
    assert.notEqual(store.inspect().grace, snapshot.grace);
  } finally { store.close(); }
  const directory = join(base, 'verifier-inspect');
  const config = relayConfig({ directory, profile, authorization: credentials(), roots, tls, clock: () => 63 });
  const verifier = new DirectDyadicVerifier({ ...config, publicKey: config.orderKeys.publicKey });
  try {
    const signature = sign(null, rotationMessage(0n, 63, revoked.root, 66, verifier.configurationId), config.orderKeys.privateKey);
    assert((await verifier.rotate({ tick: 63, sequence: 0n, root: revoked.root, graceThrough: 66, signature })).accepted);
    const state = verifier.inspect();
    assert(Object.isFrozen(state) && Object.isFrozen(state.grace));
    assert.throws(() => { state.grace.root = roots[1]; }, TypeError);
    assert.equal(verifier.inspect().grace.root, roots[0]);
  } finally { await verifier.close(); }
  return { storeAndVerifier: true };
}

async function ingressGate() {
  const live = await local('ingress', { maxAdmitted: 1 });
  try {
    const disagree = Buffer.from(first.nonce);
    disagree[0] ^= 1;
    let reply = await live.client.submit(ingressPacket(first.message, disagree, first.unsigned));
    assert(reply.authorized && reply.status === 400);
    assert.equal(live.notes.at(-1).code, 'MESSAGE_BINDING');
    reply = await live.client.submit(ingressPacket(Buffer.from('private-wrong-message'), first.nonce, first.unsigned));
    assert.equal(reply.status, 400);
    assert.equal(live.notes.at(-1).code, 'MESSAGE_BINDING');
    const before = live.relay.inspect();
    assert.equal(before.groth16Calls, 0);
    assert.equal(before.ingress.everySignature, 0);
    const unauthorized = await live.client.submit(first.bytes, { token: '00'.repeat(32) });
    assert.equal(unauthorized.status, 401);
    const rogue = tlsMaterial(join(base, 'untrusted-tls'));
    const wrongTrust = new Client(live.port, live.authorization.token, rogue.cert);
    try { await assert.rejects(wrongTrust.submit(first.bytes), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }); }
    finally { wrongTrust.close(); }
    const blocked = live.client.begin(first.bytes.length);
    const blockedResult = blocked.result.catch(() => null);
    blocked.req.write(first.bytes.subarray(0, 5));
    await blocked.connected;
    let allotted = false;
    // Wait for header admission using the test-only counter on the isolated relay.
    for (let i = 0; i < 100; i++) {
      const probe = await live.client.submit(first.bytes.subarray(0, 1));
      if (probe.status === 503) { allotted = true; break; }
      await setTimeout(5);
    }
    assert(allotted, 'partial upload did not hold the admission slot');
    const blockedReply = await live.client.submit(first.bytes);
    assert.equal(blockedReply.status, 503);
    assert.equal(blockedReply.text, 'unavailable\n');
    blocked.req.destroy();
    await blockedResult;
    assert.equal(live.relay.inspect().groth16Calls, 0);
    assert.equal(live.relay.inspect().ingress.everySignature, 0);
    assert.equal(live.relay.inspect().ingress.maximumAdmitted, 1);
    checkFeed(feedFile(live.directory), []);
    return { tls13AndPinnedPeer: true, bindingRejects: 2, unauthorized: 401, backpressure: 503, groth16: 0,
      orderSignatures: 0, maximumAdmitted: 1 };
  } finally { await live.close(); }
}

async function rotation() {
  const live = await local('revocation');
  try {
    const oldEvent = { kind: 'revoked', proof: plan.proofs.findIndex(p => p.kind === 'revoked') };
    const old = material(oldEvent, plan, proofs, artifact.policy);
    const otherEvent = { kind: 'lawful', proof: plan.proofs.findIndex(p => p.kind === 'lawful' && p.root === 1) };
    const other = material(otherEvent, plan, proofs, artifact.policy);
    assert.equal(old.proof.tick, other.proof.tick);
    live.tick(old.proof.tick);
    assert.equal((await live.client.submit(old.bytes)).status, 202);
    assert((await live.relay.rotate(revoked.root, { immediateRevoke: false, graceEndTick: old.proof.tick - 1 })).accepted);
    const after = await live.client.submit(old.bytes);
    assert.equal(after.status, 400);
    assert.equal(live.notes.at(-1).code, 'ROOT_NOT_LIVE');
    assert.equal((await live.client.submit(other.bytes)).status, 202);
    assert.equal(live.relay.inspect().groth16Calls, 2);
    assert.equal(live.relay.inspect().state.sequence, '3');
    checkFeed(feedFile(live.directory), [feedKey(old.message, old.proof.tick, 64), feedKey(other.message, other.proof.tick, 64)]);
    return { tick: old.proof.tick, roots, previousPathValid: true, postRemovalMemberCount: 63,
      sequenceAdvancedAtSameTick: true, revoked: 'ROOT_NOT_LIVE', retainedMember: 'ACCEPTED' };
  } finally { await live.close(); }
}

async function canonicalWire() {
  const live = await local('wire-regression');
  try {
    const cases = [
      [layout.arity, uint(2, 2), 'INVALID_PUBLIC_ARITY'],
      [layout.tags, uint(ORDER, 32), 'NONCANONICAL_SCALAR'],
      [layout.proof, Buffer.alloc(64), 'IDENTITY_PROOF_POINT'],
      [layout.proof + 192, Buffer.alloc(64), 'IDENTITY_PROOF_POINT'],
    ];
    for (const [offset, bytes, code] of cases) {
      const body = Buffer.from(first.unsigned);
      bytes.copy(body, offset);
      assert.equal((await live.client.submit(ingressPacket(first.message, first.nonce, body))).status, 400);
      assert.equal(live.notes.at(-1).code, code);
    }
    assert.equal(live.relay.inspect().groth16Calls, 0);
    assert.equal(live.relay.inspect().ingress.everySignature, 2);
    checkFeed(feedFile(live.directory), []);
    return { rejected: cases.map(x => x[2]), proofCalls: 0 };
  } finally { await live.close(); }
}

async function checkpoint() {
  const live = await local('checkpoint', { snapshotEvery: 1, fault(point) {
    if (point === 'checkpoint') throw new Error('injected checkpoint error');
  } });
  try {
    assert.equal((await live.client.submit(first.bytes)).status, 202);
    const note = live.notes.at(-1);
    assert(note.accepted && note.committed && note.checkpoint === 'COMMITTED_CHECKPOINT_DEFERRED');
    assert.equal(live.relay.inspect().state.pendingOutbox, 0);
    assert.equal((await live.client.submit(first.bytes)).status, 400);
    assert.equal(live.notes.at(-1).code, 'DUPLICATE_REQUEST');
    checkFeed(feedFile(live.directory), [feedKey(first.message, 63, 64)]);
    return { status: note.checkpoint, feedRecords: 1 };
  } finally { await live.close(); }
}

async function retick() {
  const live = await local('true-retick');
  try {
    const prior = plan.waves[0].requests.find(event => {
      const p = plan.proofs[event.proof];
      return p.actor === 0 && p.lane === 1;
    });
    const previous = material(prior, plan, proofs, artifact.policy);
    assert.equal((await live.client.submit(previous.bytes)).status, 202);
    const boundary = plan.waves[2].requests[0];
    const initialAttempt = material(boundary, plan, proofs, artifact.policy);
    live.tick(64);
    assert.equal((await live.client.submit(initialAttempt.bytes)).status, 400);
    assert.equal(live.notes.at(-1).code, 'RATE_CONFLICT');
    live.tick(65);
    const before = live.relay.inspect();
    assert.equal((await live.client.submit(initialAttempt.bytes)).status, 400);
    assert.equal(live.notes.at(-1).code, 'TICK_MISMATCH');
    const stale = live.relay.inspect();
    assert.equal(stale.groth16Calls, before.groth16Calls);
    assert.equal(stale.ingress.everySignature, before.ingress.everySignature);
    const target = plan.proofs[plan.waves[3].requests.find(event => event.kind === 'freshRetry').proof];
    assert(messageFor(target).equals(initialAttempt.message) && nonceFor(target).equals(initialAttempt.nonce));
    const start = performance.now();
    const regenerated = await makeProof(artifact, [initial, revoked], target,
      input => groth16.fullProve(input, artifact.wasm, artifact.zkey));
    const regenerationMs = performance.now() - start;
    assert.equal((await live.client.submit(ingressPacket(initialAttempt.message, initialAttempt.nonce, regenerated))).status, 202);
    checkFeed(feedFile(live.directory), [feedKey(previous.message, 63, 64), feedKey(initialAttempt.message, 65, 64)]);
    return { rejectedAt: 64, freshTick: 65, staleCode: 'TICK_MISMATCH', sameMessageAndNonce: true,
      newProofGeneratedOnline: true, regenerationMs, publishedOnce: true };
  } finally { await live.close(); }
}

async function crashes() {
  const rows = [];
  for (const point of ['partial', 'synced', 'afterFeedSync']) {
    const directory = join(base, point);
    const settings = { directory, profile, authorization: credentials(), roots, tlsDirectory, tick: 63, snapshotEvery: 0 };
    const a = await childRelay({ ...settings, interruption: point }, join(base, point + '-kill.json'));
    const c = new Client(a.port, settings.authorization.token, tls.cert);
    await assert.rejects(c.submit(first.bytes));
    c.close();
    const died = await a.exit;
    assert(died.code !== 0 && died.stdout.includes('interrupt at ' + point), died.stderr);
    const before = feedFile(directory);
    assert.equal(before.length, point === 'afterFeedSync' ? 1 : 0);
    const b = await childRelay(settings, join(base, point + '-recover.json'));
    const c2 = new Client(b.port, settings.authorization.token, tls.cert);
    try {
      const startup = b.startup;
      assert.equal(startup.truncatedBytes, point === 'partial' ? 12 : 0);
      assert.equal(startup.pending, point === 'partial' ? 0 : 1);
      assert.equal(startup.pushed, point === 'synced' ? 1 : 0);
      assert.equal(startup.deduplicated, point === 'afterFeedSync' ? 1 : 0);
      const observed = await b.command('observe');
      assert.equal(observed.state.groth16Calls, 0);
      const retried = await c2.submit(first.bytes);
      assert.equal(retried.status, point === 'partial' ? 202 : 400);
      const after = feedFile(directory);
      checkFeed(after, [feedKey(first.message, 63, 64)]);
      if (before.length) assert.equal(before[0].publicId, after[0].publicId);
      assert.equal((await b.command('observe')).state.state.pendingOutbox, 0);
      rows.push({ interruption: point, feedBeforeRestart: before.length, feedAfterRetry: after.length, startup });
    } finally { c2.close(); await b.stop(); }
  }
  return rows;
}

async function signedReceiptTtl() {
  const directory = join(base, 'ttl');
  const config = relayConfig({ directory, profile, authorization: credentials(), roots, tls, clock: () => 63, snapshotEvery: 1 });
  const service = new DirectDyadicVerifier({ ...config, publicKey: config.orderKeys.publicKey });
  try {
    const proofPacket = signedPacket(first.unsigned, 0n, config.orderKeys.privateKey);
    assert((await service.submit(proofPacket, first)).accepted);
    const again = await service.submit(proofPacket, first);
    assert(again.replay && !again.committed);
    const position = 1n;
    const expiry = 127;
    const sig = sign(null, rotationMessage(position, expiry, revoked.root, null, service.configurationId),
      config.orderKeys.privateKey);
    assert((await service.rotate({ tick: expiry, sequence: position, root: revoked.root, graceThrough: null, signature: sig })).accepted);
    assert.equal(service.inspect().receipts, 1);
    assert.equal(service.inspect().acceptedIds, 0);
    assert.equal(service.inspect().pendingOutbox, 1);
    assert.equal((await service.submit(proofPacket, first)).code, 'INVALID_ORDER_SEQUENCE');
    assert.equal((await service.submit(signedPacket(first.unsigned, 2n, config.orderKeys.privateKey), first)).code,
      'INVALID_ORDER_SEQUENCE');
    assert.equal(service.verificationCalls, 1);
    return { expiredAtExactCutoff: true, pendingRetainedAcrossExpiry: true, inactiveReceiptRejected: true };
  } finally { await service.close(); }
}

async function differential() {
  const directory = join(base, 'mixed');
  const authorization = credentials();
  let tick = 63;
  const notes = [];
  const config = relayConfig({ directory, profile, authorization, tls, roots, clock: () => tick,
    snapshotEvery: 24, audit: note => notes.push(note) });
  let service = new RelayService(config);
  let client = new Client(await service.start(), authorization.token, tls.cert);
  const oracle = new ReferenceFifo(64);
  const accepted = [];
  const rejected = [];
  const rawTags = new Set();
  const collectedIds = [];
  const counts = {};
  const plaintextAccepted = new Map();
  let capacityWouldPermit = 0;
  const restarts = [];
  let requests = 0;
  let seed = 380217;
  const permutation = items => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  try {
    for (const [i, wave] of plan.waves.entries()) {
      tick = wave.tick;
      if (wave.rotate) {
        assert((await service.rotate(revoked.root)).committed);
        counts.rotation = 1;
        continue;
      }
      for (const event of permutation(wave.requests)) {
        const packet = material(event, plan, proofs, artifact.policy, 'test-' + requests);
        const wanted = expectedCode(event, packet.proof, oracle, tick);
        const reply = await client.submit(packet.bytes);
        requests++;
        assert(reply.authorized);
        assert.equal(notes.at(-1).code, wanted);
        assert.equal(reply.status, wanted === 'ACCEPTED' ? 202 : 400);
        assert.equal(reply.text, wanted === 'ACCEPTED' ? 'accepted\n' : 'not accepted\n');
        const key = feedKey(packet.message, tick, 64);
        const liveTicks = (plaintextAccepted.get(packet.proof.actor) ?? []).filter(time => time > tick - 64);
        if (wanted === 'ACCEPTED') {
          assert(liveTicks.length < 8, 'accepted trace violates the independent capacity-only FIFO');
          liveTicks.push(tick);
          plaintextAccepted.set(packet.proof.actor, liveTicks);
          accepted.push(key);
        }
        else if (!['duplicate'].includes(event.kind)) rejected.push(key);
        if (wanted === 'RATE_CONFLICT' && liveTicks.length < 8) capacityWouldPermit++;
        if (notes.at(-1).id) collectedIds.push(notes.at(-1).id);
        for (let offset = layout.tags; offset < layout.proof; offset += 32) {
          const tag = packet.unsigned.subarray(offset, offset + 32);
          rawTags.add(tag.toString('hex'));
          rawTags.add(tag.toString('base64'));
        }
        counts[wanted] = (counts[wanted] ?? 0) + 1;
      }
      if (i === 6 || i === 12) {
        client.close();
        await service.close();
        service = new RelayService(config);
        client = new Client(await service.start(), authorization.token, tls.cert);
        restarts.push(service.inspect().startup);
        checkFeed(service.publicView(), accepted, collectedIds);
      }
    }
    const rows = feedFile(directory);
    checkFeed(rows, accepted, collectedIds);
    for (const key of rejected) {
      // A retried/duplicate payload can already be legitimately public; the exact multiset check above disallows a new row.
      if (!accepted.includes(key)) assert(!rows.some(row => row.coarseWindowBucket + ':' + row.payload === key));
    }
    const serialized = JSON.stringify(rows);
    for (const tag of rawTags) assert(!serialized.includes(tag));
    assert(requests >= 200 && restarts.length === 2);
    for (const code of ['RATE_CONFLICT', 'DUPLICATE_REQUEST', 'INVALID_GROTH16', 'ROOT_NOT_LIVE', 'INVALID_G2_SUBGROUP',
      'MESSAGE_BINDING', 'TICK_MISMATCH', 'INVALID_VERSION']) assert(counts[code] > 0, code);
    return { requests, agreement: requests, counts, acceptedFeedRows: rows.length, observerBoundary: true,
      capacityOnlyWouldPermitLaneConflicts: capacityWouldPermit, plaintextQuotaViolations: 0,
      checkedTagEncodings: rawTags.size, restarts };
  } finally { client.close(); await service.close(); }
}

await (async () => {
  globalThis.curve_bn128 = await buildBn128(true);
  const result = { immutable: await immutableInspect(), ingress: await ingressGate(), revocation: await rotation(),
    wire: await canonicalWire(), checkpoint: await checkpoint(), retick: await retick(),
    crashes: await crashes(), ttl: await signedReceiptTtl(),
    differential: await differential() };
  writeFileSync(new URL('./relay-v4-results.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
  console.log('Relay v4 conformance passed:', result.differential.requests, 'matched mixed events and three live process crashes.');
})();
