import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { join } from 'node:path';
import { buildBn128 } from 'ffjavascript';
import { circuit, registry } from './fixtures.mjs';
import { trace } from './trace.mjs';
import { cache, checkFeed, childRelay, Client, credentials, expectedCode, feedKey, loadProofs, material,
  ReferenceFifo, tlsMaterial } from '../test/support.mjs';

const seed = 0x73e4a205;
const folder = mkdtempSync(join(cache, 'eval-'));
const tlsDirectory = join(folder, 'tls');
const tls = tlsMaterial(tlsDirectory);
const roots = (await registry()).map(snapshot => String(snapshot.root));
const resultsPath = new URL('./long-lived-results.json', import.meta.url);
const widthOrder = (seed & 4) ? [64, 65536] : [65536, 64];
const order = [0, 1].flatMap(round => (round ? [...widthOrder].reverse() : widthOrder).flatMap(width => {
  const alignedFirst = Boolean((seed >> (width === 64 ? 0 : 1)) & 1) !== Boolean(round);
  return (alignedFirst ? ['aligned', 'dyadic'] : ['dyadic', 'aligned']).map(mode => ({ mode, width, round }));
}));
const capacity = 8;
const batchSize = 8;

function summary(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: sorted.length, p50: at(0.50), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) };
}

const feed = directory => readFileSync(join(directory, 'public_feed.ndjson'), 'utf8')
  .trim().split('\n').filter(Boolean).map(JSON.parse);

async function pressure(child, client, body) {
  // Hold eight accepted header/body slots with intentionally incomplete TLS uploads.
  const blockers = Array.from({ length: capacity }, () => client.begin(body.length));
  const settled = blockers.map(x => x.result.catch(() => null));
  for (const item of blockers) item.req.write(body.subarray(0, 8));
  const before = await child.command('observe');
  // Short requests fail the size check when there is room, and return 503 after all slots are reserved.
  let full = false;
  for (let i = 0; i < 25; i++) {
    const answer = await client.submit(Buffer.of(0));
    if (answer.status === 503) { full = true; break; }
  }
  assert(full);
  const overload = await Promise.all(Array.from({ length: 4 }, () => client.submit(body)));
  assert(overload.every(x => x.status === 503 && x.text === 'unavailable\n'));
  for (const item of blockers) item.req.destroy();
  await Promise.all(settled);
  // A queued close/abort notification can reach the isolated child on the next poll.
  let after;
  for (let i = 0; i < 30; i++) {
    after = await child.command('observe');
    if (after.observations.filter(item => item.code === 'BACKPRESSURE').length || i > 0) break;
  }
  assert.equal(after.state.groth16Calls, before.state.groth16Calls);
  assert.equal(after.state.ingress.everySignature, before.state.ingress.everySignature);
  assert.equal(after.state.state.accepted, before.state.state.accepted);
  return { offeredConcurrent: 12, held: capacity, rejectedBeforeRead: 4, groth16Calls: 0,
    latencyMs: summary(overload.map(x => x.rttMs)), maximumAdmitted: after.state.ingress.maximumAdmitted };
}

async function recoverHeavy(settings, child, client, packet, expected, label, lastTick) {
  await child.command('arm', { interruption: 'synced' });
  await assert.rejects(client.submit(packet.bytes));
  const stop = await child.exit;
  assert(stop.stdout.includes('interrupt at synced') && stop.code !== 0);
  const directory = settings.directory;
  const before = feed(directory);
  checkFeed(before, expected);
  const complete = [...expected, feedKey(packet.message, lastTick, settings.profile.endsWith('65536') ? 65536 : 64)];
  const copy = join(folder, label + '-full-replay');
  mkdirSync(copy);
  for (const name of ['events.wal', 'public_feed.ndjson']) copyFileSync(join(directory, name), join(copy, name));
  const runs = [];
  for (const [kind, dir] of [['full', copy], ['checkpoint', directory]]) {
    const recovered = await childRelay({ ...settings, directory: dir, tick: lastTick }, join(folder, label + '-' + kind + '.json'));
    const connection = new Client(recovered.port, settings.authorization.token, tls.cert);
    try {
      assert.equal(recovered.startup.pending, 1);
      assert.equal(recovered.startup.pushed, 1);
      assert.equal(recovered.startup.snapshot, kind === 'checkpoint');
      assert.equal((await recovered.command('observe')).state.groth16Calls, 0);
      const published = feed(dir);
      checkFeed(published, complete);
      assert.equal((await connection.submit(packet.bytes)).status, 400);
      assert.deepEqual(feed(dir), published);
      const view = await recovered.command('observe');
      assert.equal(view.state.groth16Calls, 0);
      assert.equal(view.state.state.pendingOutbox, 0);
      assert.equal(view.state.state.accepted, complete.length);
      runs.push({ kind, ...recovered.startup, acceptedRecovered: complete.length, beforeCount: before.length,
        afterCount: published.length, storage: view.storage });
    } finally {
      connection.close();
      await recovered.stop();
    }
  }
  assert(complete.length >= 2000);
  return { exactOnce: true, pendingDelivered: 1, runs };
}

function eventOrder(requests, wave, seed, width) {
  // Same seeded within-wave schedule for both schemes and both rounds at a given W.
  let x = (seed ^ wave ^ width) >>> 0;
  const sequence = [...requests];
  for (let i = sequence.length - 1; i > 0; i--) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const j = x % (i + 1);
    [sequence[i], sequence[j]] = [sequence[j], sequence[i]];
  }
  return sequence;
}

async function trial({ mode, width, round }) {
  const profile = mode + '-' + width;
  const artifact = circuit(profile);
  const plan = trace(width);
  const pool = loadProofs(profile, plan);
  const key = profile + '-' + round;
  const directory = join(folder, key);
  const authorization = credentials();
  const settings = { directory, profile, roots, authorization, tlsDirectory, tick: plan.waves[0].tick,
    snapshotEvery: 128, maxAdmitted: capacity };
  const child = await childRelay(settings, join(folder, key + '.json'));
  const client = new Client(child.port, authorization.token, tls.cert, 16);
  let alive = true;
  try {
    const oracle = new ReferenceFifo(width, mode);
    const feeds = [];
    const responseSamples = [];
    const serverSamples = [];
    const storageTimeline = [];
    const expectedCounts = {};
    const loggedCounts = {};
    const kindCounts = {};
    const rotations = [];
    const warmBody = material(plan.waves[0].requests[0], plan, pool, artifact.policy).bytes;
    const pressureMetrics = await pressure(child, client, warmBody);
    client.close();
    // Use a fresh keep-alive agent after the overload probe, so no aborts carry into timed traffic.
    const active = new Client(child.port, authorization.token, tls.cert, batchSize);
    const until = plan.waves.length - 1;
    const recoveryEvent = plan.waves[until].requests.at(-1);
    const pending = material(recoveryEvent, plan, pool, artifact.policy);
    let busyMs = 0;
    const wall = performance.now();
    try {
      for (const [waveIndex, wave] of plan.waves.entries()) {
        await child.command('tick', { tick: wave.tick });
        if (wave.rotate) {
          const start = performance.now();
          const rotate = await child.command('rotate', { root: roots[wave.rotate] });
          assert.equal(rotate.code, 'ROTATED');
          rotations.push({ tick: wave.tick, immediateRevoke: true, durationMs: performance.now() - start });
          continue;
        }
        const input = waveIndex === until ? wave.requests.slice(0, -1) : wave.requests;
        const shuffled = eventOrder(input, waveIndex, seed, width);
        for (let offset = 0; offset < shuffled.length; offset += batchSize) {
          const subset = shuffled.slice(offset, offset + batchSize).map((event, i) => {
            const packet = material(event, plan, pool, artifact.policy, waveIndex + '-' + (offset + i));
            const expected = expectedCode(event, packet.proof, oracle, wave.tick);
            expectedCounts[expected] = (expectedCounts[expected] ?? 0) + 1;
            kindCounts[event.kind] = (kindCounts[event.kind] ?? 0) + 1;
            if (expected === 'ACCEPTED') feeds.push(feedKey(packet.message, wave.tick, width));
            return { packet, event, expected };
          });
          const started = performance.now();
          const replies = await Promise.all(subset.map(({ packet }) => active.submit(packet.bytes)));
          busyMs += performance.now() - started;
          for (const [i, answer] of replies.entries()) {
            const { expected, event, packet } = subset[i];
            assert(answer.authorized && answer.status === (expected === 'ACCEPTED' ? 202 : 400),
              key + ' ' + waveIndex + ' ' + event.kind + ' ' + expected + ' got ' + answer.status);
            responseSamples.push({ ...answer, kind: event.kind, expected, bytes: packet.bytes.length });
          }
        }
        const observed = await child.command('observe');
        // Abort notifications from the isolated pressure fixture can finish after its agent closed.
        const admission = observed.observations.filter(note => note.timings.ingressMs !== undefined);
        assert.equal(admission.length, input.length);
        for (const note of admission) {
          loggedCounts[note.code] = (loggedCounts[note.code] ?? 0) + 1;
          serverSamples.push({ code: note.code, ...note.timings });
        }
        storageTimeline.push({ tick: wave.tick, ...observed.state.state, storage: observed.storage, rss: observed.rss });
        if ((waveIndex + 1) % 8 === 0) console.log(key, responseSamples.length, 'requests');
      }
      const wallMs = performance.now() - wall;
      assert.deepEqual(loggedCounts, expectedCounts);
      const count = responseSamples.length;
      const accepts = expectedCounts.ACCEPTED;
      const minimum = width === 64 ? 2400 : 2400;
      assert(count >= minimum && accepts >= 2000 && rotations.length === 1);
      checkFeed(feed(directory), feeds);
      const completed = await child.command('observe');
      const groth = completed.state.groth16Calls;
      assert.equal(groth, serverSamples.filter(m => m.groth16Ms !== undefined).length);
      const stageMetrics = Object.fromEntries(['ingressMs', 'queueMs', 'bindingMs', 'signingMs', 'subgroupMs',
        'groth16Ms', 'walMs', 'checkpointMs', 'outboxMs', 'serverMs'].map(stage =>
        [stage, summary(serverSamples.map(sample => sample[stage]).filter(value => value !== undefined))]));
      const recovery = mode === 'dyadic' && width === 65536 && round === 1 ?
        await recoverHeavy(settings, child, active, pending, feeds, key, plan.waves[until].tick) : null;
      if (recovery) alive = false;
      return { mode, width, round, requests: count, accepts, rejects: count - accepts, matchedOracle: count,
        expectedCounts, kindCounts, realGroth16: groth, rotations, credentialCount: 64,
        uniquePlannedProofs: plan.proofs.length, distinctProofInputsUsed: plan.proofs.length - 1,
        proofBatchDigests: pool.batches, proofBackendCounts: [...pool.bodies.values()].reduce((out, item) => {
          out[item.backend] = (out[item.backend] ?? 0) + 1;
          return out;
        }, {}),
        regenerationFixtureMs: summary(plan.proofs.map((d, i) => d.kind === 'freshRetry' ? pool.bodies.get(i).proofMs : null)
          .filter(x => x !== null)),
        wallMs, busyMs, requestPerSecond: count * 1000 / wallMs, acceptPerSecond: accepts * 1000 / wallMs,
        rejectPerSecond: (count - accepts) * 1000 / wallMs, concurrentClients: batchSize,
        tlsHandshakeMs: summary(responseSamples.filter(x => x.freshTls).map(x => x.handshakeMs)),
        endToEndMs: summary(responseSamples.map(x => x.rttMs)),
        acceptMs: summary(responseSamples.filter(x => x.status === 202).map(x => x.rttMs)),
        rejectMs: summary(responseSamples.filter(x => x.status === 400).map(x => x.rttMs)),
        stageMetrics, storageTimeline, peakLiveTags: Math.max(...storageTimeline.map(x => x.liveTags)),
        peakLiveReceipts: Math.max(...storageTimeline.map(x => x.receipts)),
        peakRssBytes: Math.max(...storageTimeline.map(x => x.rss)), finalStorage: completed.storage,
        maximumAdmitted: completed.state.ingress.maximumAdmitted, pressure: pressureMetrics, recovery,
        rawClient: responseSamples, rawServer: serverSamples };
    } finally { active.close(); }
  } finally {
    client.close();
    if (alive) await child.stop();
  }
}

const result = { environment: { cpu: cpus()[0].model.trim(), logicalCpus: cpus().length,
  platform: process.platform, release: release(), node: process.version },
  methodology: { seed, order, quota: 8, depth: 20, registryCapacity: 2 ** 20, activeCredentials: 64,
    connectionsPerBatch: batchSize, checkpointsEveryOrderedDecisions: 128,
    configuration: 'pinned loopback TLS 1.3, eight bounded request-body/queue slots, one serialized sequencer',
    orderClock: 'trusted experiment clock advanced between requests waves by private process control',
    keys: 'read-only v2 development Groth16 setup; proven witnesses and per-request snarkjs verification',
    freshness: 'no accepted proof reused within a trial; exact trace repeated in independent randomized trials',
    endpoint: 'TLS request start through durable public feed and durable outbox acknowledgement',
    snapshots: 'one full decision WAL per trial; all snapshots retain live IDs/receipts and pending outbox',
    controlEvents: 'one actual immediate revocation plus old-root probes; one separate fresh acceptance held for crash recovery' },
  roots, trials: [] };

function save() {
  const next = new URL('./long-lived-results.next', import.meta.url);
  writeFileSync(next, JSON.stringify(result, null, 2) + '\n');
  renameSync(next, resultsPath);
}

// Warm the parent curve only for benchmark support checks; each service child builds its own engine.
globalThis.curve_bn128 = await buildBn128(true);
for (const pair of order) {
  console.log('Starting', pair.mode, pair.width, 'trial', pair.round + 1);
  const row = await trial(pair);
  result.trials.push(row);
  save();
  console.log('Completed', row.mode, row.width, row.requests, 'requests,', row.accepts, 'accepted,',
    row.realGroth16, 'verified,', row.peakLiveTags, 'peak live tags');
}
result.complete = true;
save();
