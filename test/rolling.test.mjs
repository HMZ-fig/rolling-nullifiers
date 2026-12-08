import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DOMAIN,
  MemoryStore,
  RollingClient,
  RollingRateLimiter,
  activeWindowInfo,
  allCutsLowerBound,
  bitWidth,
  coversOverlap,
  createHttpMiddleware,
  createRequestLabels,
  dyadicCover,
  framePart,
  generateSecret,
  labelCount,
  publicAdmissionReply,
  sharedLabels,
  verifyDyadicInvariants,
} from '../src/index.mjs';
import { createDemoServer } from '../examples/http-server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/rolling-cli.mjs');

test('dyadic cover satisfies exact rolling-window invariant across power-of-two and non-power-of-two W', () => {
  const windows = [1, 2, 3, 5, 7, 8, 10, 15, 16, 24, 64];
  for (const W of windows) {
    assert.equal(labelCount(W), 1 + bitWidth(W));
    const res = verifyDyadicInvariants(W, { horizon: Math.min(Math.max(W * 3, W + 10), 200), startTick: 0 });
    assert.equal(res.ok, true, `Invariant failed for W=${W}: ${res.violation ?? ''}`);

    // Arbitrary non-zero startTick offset (crossing multi-block seams)
    const offsetRes = verifyDyadicInvariants(W, { horizon: Math.min(W * 2 + 6, 80), startTick: W * 17 + Math.floor(W / 2) });
    assert.equal(offsetRes.ok, true, `Offset invariant failed for W=${W}: ${offsetRes.violation ?? ''}`);

    // Exact boundary check around coarse block seam b*W
    const seam = W * 5;
    if (W > 1) {
      assert.equal(coversOverlap(seam - 1, seam, W), true);
      assert.equal(coversOverlap(seam - 1, seam + W - 2, W), true);
    }
    assert.equal(coversOverlap(seam - 1, seam - 1 + W, W), false);
    assert.deepEqual(sharedLabels(seam - 1, seam - 1 + W, W), []);
  }

  // All-cuts lower bound sanity checks (Theorem 1)
  assert.deepEqual(allCutsLowerBound(1), { windowTicks: 1, lowerBound: 1, dyadicLoad: 1, optimalByAllCuts: true });
  assert.deepEqual(allCutsLowerBound(64), { windowTicks: 64, lowerBound: 7, dyadicLoad: 7, optimalByAllCuts: true });
  assert.deepEqual(activeWindowInfo(130, 64), { block: 2, activeBlocks: [1, 2], expiryCutoff: 66 });
});

test('fixed equality labels enforce cross-window unlinkability, scope/lane isolation, and SubtleCrypto parity', async () => {
  const secret = 'client-secret-01';
  const W = 12;

  const at0 = createRequestLabels({ secret, scope: 'payments', tick: 5, windowTicks: W, lane: 0 });
  const at16 = createRequestLabels({ secret, scope: 'payments', tick: 16, windowTicks: W, lane: 0 }); // dist = 11 < 12
  const at17 = createRequestLabels({ secret, scope: 'payments', tick: 17, windowTicks: W, lane: 0 }); // dist = 12 == W

  const set0 = new Set(at0.tags);
  assert.equal(at16.tags.some((t) => set0.has(t)), true, 'within-window same-lane tags must collide');
  assert.equal(at17.tags.some((t) => set0.has(t)), false, 'cross-window same-lane tags must be completely disjoint');

  // Scope isolation & lane isolation at identical tick
  const diffScope = createRequestLabels({ secret, scope: 'uploads', tick: 5, windowTicks: W, lane: 0 });
  const diffLane = createRequestLabels({ secret, scope: 'payments', tick: 5, windowTicks: W, lane: 1 });
  const diffSecret = createRequestLabels({ secret: 'other-client', scope: 'payments', tick: 5, windowTicks: W, lane: 0 });
  assert.equal(diffScope.tags.some((t) => set0.has(t)), false);
  assert.equal(diffLane.tags.some((t) => set0.has(t)), false);
  assert.equal(diffSecret.tags.some((t) => set0.has(t)), false);

  // RollingClient offline lane tracking
  const client = new RollingClient({ secret: generateSecret(), scope: 'chat', windowTicks: 10, maxRequests: 2 });
  assert.deepEqual(client.availableLanes(0), [0, 1]);
  const r0 = client.prepareRequest({ tick: 4, markAccepted: true });
  assert.equal(r0.lane, 0);
  assert.equal(r0.headers['x-rolling-tick'], '4');
  assert.equal(r0.headers['x-rolling-tags'].split(',').length, labelCount(10));
  assert.deepEqual(client.availableLanes(13), [1]);
  assert.deepEqual(client.availableLanes(14), [0, 1]);

  // Byte-for-byte parity with Web Crypto SubtleCrypto framing used in demo/index.html
  const enc = new TextEncoder();
  const concatFrame = (parts) => Buffer.concat(parts.map((p) => framePart(p)));
  const secretKey = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const laneKeyBuf = new Uint8Array(
    await globalThis.crypto.subtle.sign(
      'HMAC',
      secretKey,
      concatFrame([`${DEFAULT_DOMAIN}/lane-key`, 'payments', '0']),
    ),
  );
  const laneCryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    laneKeyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const cover = dyadicCover(5, W);
  const webTags = await Promise.all(
    cover.labels.map(async (lbl) => {
      const sig = await globalThis.crypto.subtle.sign(
        'HMAC',
        laneCryptoKey,
        concatFrame([`${DEFAULT_DOMAIN}/tag`, String(W), lbl.id]),
      );
      return Buffer.from(sig).toString('hex');
    }),
  );
  assert.deepEqual(webTags, at0.tags);
});

test('RollingRateLimiter enforces exact K=1 and K>1 sliding boundaries with zero boundary double-spend', () => {
  // K = 1 across coarse block seam (W = 10: seam at tick 10)
  const lim1 = new RollingRateLimiter({ windowTicks: 10, maxRequests: 1, scope: 'login' });
  assert.equal(lim1.consume({ secret: 'u1', tick: 9 }).accepted, true);
  // Fixed-epoch limiters would allow tick 10 (boundary double-spend); Direct Dyadic must reject!
  const seamReject = lim1.consume({ secret: 'u1', tick: 10 });
  assert.equal(seamReject.accepted, false);
  assert.equal(seamReject.code, 'RATE_CONFLICT');
  assert.equal(seamReject.retryAfterTicks, 9);
  // Still inside window at t + W - 1 = 18 -> rejected
  assert.equal(lim1.consume({ secret: 'u1', tick: 18 }).accepted, false);
  // Exact boundary t + W = 19 -> admitted!
  assert.equal(lim1.consume({ secret: 'u1', tick: 19 }).accepted, true);

  // K = 3 sliding quota across arbitrary offsets
  const lim3 = new RollingRateLimiter({ windowTicks: 10, maxRequests: 3, scope: 'api' });
  assert.equal(lim3.consume({ secret: 'alice', tick: 2 }).lane, 0);
  assert.equal(lim3.consume({ secret: 'alice', tick: 5 }).lane, 1);
  assert.equal(lim3.consume({ secret: 'alice', tick: 9 }).lane, 2);

  // 4th request at tick 11 (within 10 of tick 2, 5, 9) must reject with retryAfterTicks = 1 (tick 12)
  const r4 = lim3.consume({ secret: 'alice', tick: 11 });
  assert.equal(r4.accepted, false);
  assert.equal(r4.retryAfterTicks, 1);

  // At tick 12 (2 + 10), lane 0 expires and admits cleanly; tick 13 still has lanes 0(12), 1(5), 2(9) full
  const r5 = lim3.consume({ secret: 'alice', tick: 12 });
  assert.equal(r5.accepted, true);
  assert.equal(r5.lane, 0);
  assert.equal(lim3.consume({ secret: 'alice', tick: 14 }).accepted, false);
  assert.equal(lim3.consume({ secret: 'alice', tick: 15 }).accepted, true);

  // Explicit single-lane occupancy rejects busy lane even when another lane is open
  const singleLane = new RollingRateLimiter({ windowTicks: 8, maxRequests: 2 });
  assert.equal(singleLane.consume({ secret: 'bob', tick: 3, lane: 0 }).accepted, true);
  assert.equal(singleLane.consume({ secret: 'bob', tick: 7, lane: 0 }).accepted, false);
  assert.equal(singleLane.consume({ secret: 'bob', tick: 7, lane: 1 }).accepted, true);
});

test('multi-scope isolation, uniform rejection privacy, expiry pruning, and JSON persistence roundtrip', () => {
  const audit = [];
  const limiter = new RollingRateLimiter({
    windowTicks: 8,
    maxRequests: 1,
    scope: 'scope-a',
    uniformRejection: true,
    monotonic: true,
    onAudit: (ev) => audit.push(ev),
  });

  // Same secret across distinct scopes does not collide
  const a1 = limiter.consume({ secret: 'shared-user', scope: 'scope-a', tick: 4 });
  const b1 = limiter.consume({ secret: 'shared-user', scope: 'scope-b', tick: 4 });
  assert.deepEqual(a1, { accepted: true, status: 202, body: 'accepted\n' });
  assert.deepEqual(b1, { accepted: true, status: 202, body: 'accepted\n' });

  // Uniform rejection hides rate conflict, invalid tags, and stale ticks identically
  const conflictReply = limiter.consume({ secret: 'shared-user', scope: 'scope-a', tick: 11 });
  const invalidTagsReply = limiter.admitTags({ tags: ['too-short'], tick: 11 });
  const staleTickReply = limiter.admitTags({ tags: ['a', 'b', 'c', 'd'], tick: 1 });
  const expectedUniform = { accepted: false, status: 400, body: 'not accepted\n' };
  assert.deepEqual(conflictReply, expectedUniform);
  assert.deepEqual(invalidTagsReply, expectedUniform);
  assert.deepEqual(staleTickReply, expectedUniform);
  assert.deepEqual(publicAdmissionReply({ accepted: false, code: 'SERVICE_UNAVAILABLE' }), {
    status: 503,
    body: 'unavailable\n',
  });
  assert.equal(audit.at(-3).code, 'RATE_CONFLICT');
  assert.equal(audit.at(-2).code, 'INVALID_TAGS');
  assert.equal(audit.at(-1).code, 'STALE_TICK');

  // Snapshot roundtrip preserves active tags & counters
  const snapshot = JSON.parse(JSON.stringify(limiter.toJSON()));
  const restored = RollingRateLimiter.fromJSON(snapshot, { uniformRejection: false });
  assert.equal(restored.consume({ secret: 'shared-user', scope: 'scope-a', tick: 11 }).accepted, false);
  assert.equal(restored.consume({ secret: 'shared-user', scope: 'scope-a', tick: 12 }).accepted, true);
  assert.equal(MemoryStore.fromJSON(snapshot.store).acceptedCount, 2);

  // Expiry pruning keeps retained buckets strictly <= 2 across 300 windows (all offsets mod 16)
  const longRun = new RollingRateLimiter({ windowTicks: 16, maxRequests: 1 });
  const client = new RollingClient({ secret: 'prune-test', windowTicks: 16, maxRequests: 1 });
  for (let i = 0; i < 300; i++) {
    const tick = i * 17;
    const req = client.prepareRequest({ tick });
    const res = longRun.admit({ tags: req.tags, tick });
    assert.equal(res.accepted, true);
    assert.ok(longRun.stats(tick).retainedBuckets <= 2, 'retained buckets must stay <= 2');
  }
  assert.equal(longRun.stats().prunedBuckets, 299);
  assert.equal(longRun.stats().retainedBuckets, 1);
});

function requestHttp(port, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('HTTP middleware enforces rolling limits in anonymous tag mode and key mode on an ephemeral port', async (t) => {
  let nowMs = 10_000; // tick 10 with tickMs=1000
  const { server } = createDemoServer({
    windowTicks: 10,
    tickMs: 1000,
    maxRequests: 2,
    uniformRejection: true,
    maxClockSkewTicks: 1,
    hmacSecret: 'test-hmac-secret',
    clock: () => nowMs,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();

  // Key-managed mode: quota = 2 within W = 10 ticks
  const k1 = await requestHttp(port, '/api/resource', { 'x-api-key': 'alice' });
  const k2 = await requestHttp(port, '/api/resource', { 'x-api-key': 'alice' });
  const k3 = await requestHttp(port, '/api/resource', { 'x-api-key': 'alice' });
  assert.equal(k1.status, 202);
  assert.equal(k2.status, 202);
  assert.equal(k3.status, 400);
  assert.equal(k3.body, 'not accepted\n');

  // Advance exactly W ticks (to tick 20): Alice is admitted again
  nowMs = 20_000;
  const k4 = await requestHttp(port, '/api/resource', { 'x-api-key': 'alice' });
  assert.equal(k4.status, 202);

  // Anonymous fixed-label mode (x-rolling-tags)
  const wallet = new RollingClient({ secret: 'anon-secret', scope: 'http-demo', windowTicks: 10, maxRequests: 1 });
  const req1 = wallet.prepareRequest({ tick: 20 });
  const a1 = await requestHttp(port, '/api/resource', req1.headers);
  assert.equal(a1.status, 202);

  // Same anonymous client at tick 21 (distance 1 < 10) -> uniform 400 "not accepted\n"
  nowMs = 21_000;
  const req2 = wallet.prepareRequest({ tick: 21 });
  const a2 = await requestHttp(port, '/api/resource', req2.headers);
  assert.equal(a2.status, 400);
  assert.equal(a2.body, 'not accepted\n');

  // Clock skew > maxClockSkewTicks also returns uniform 400 "not accepted\n"
  const skew = await requestHttp(port, '/api/resource', { ...req2.headers, 'x-rolling-tick': '99' });
  assert.equal(skew.status, 400);
  assert.equal(skew.body, 'not accepted\n');

  // Non-uniform middleware exposes HTTP 429 + Retry-After
  let t2Ms = 5_000;
  const verboseGuard = createHttpMiddleware({
    windowTicks: 8,
    tickMs: 1000,
    maxRequests: 1,
    mode: 'key',
    uniformRejection: false,
    hmacSecret: 'verbose-secret',
    clock: () => t2Ms,
  });
  const verboseSrv = http.createServer((req, res) => {
    verboseGuard(req, res, () => { res.statusCode = 200; res.end('ok'); });
  });
  await new Promise((resolve) => verboseSrv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => verboseSrv.close(resolve)));
  const p2 = verboseSrv.address().port;
  assert.equal((await requestHttp(p2, '/', { 'x-api-key': 'bob' })).status, 200);
  const limited = await requestHttp(p2, '/', { 'x-api-key': 'bob' });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '8');
  assert.equal(JSON.parse(limited.body).error, 'RATE_CONFLICT');

  // Health & interactive widget routes
  const health = await requestHttp(port, '/health');
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).ok, true);
  const widget = await requestHttp(port, '/');
  assert.equal(widget.status, 200);
  assert.match(widget.body, /Direct Dyadic Interactive Widget/);
});

test('CLI subcommands (cover, tag, simulate, bench, --help) execute cleanly', () => {
  const runCli = (args) => execFileSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' });

  const helpOut = runCli(['--help']);
  assert.match(helpOut, /rolling-nullifiers v1\.0\.0/);

  const coverJson = JSON.parse(runCli(['cover', '--window', '16', '--tick', '31', '--compare', '32', '--verify', '--json']));
  assert.equal(coverJson.cover.labelCount, 5);
  assert.equal(coverJson.comparison.overlaps, true);
  assert.equal(coverJson.verification.ok, true);

  const tagJson = JSON.parse(runCli(['tag', '--window', '16', '--tick', '31', '--secret', 'cli-sec', '--lane', '0', '--json']));
  assert.equal(tagJson.labels.length, 5);
  assert.equal(tagJson.headers['x-rolling-tags'].split(',').length, 5);

  const simJson = JSON.parse(runCli(['simulate', '--window', '10', '--quota', '2', '--ticks', '0,3,9,10,11,13,20', '--json']));
  assert.equal(simJson.summary.accepted, 5);
  assert.equal(simJson.summary.rejected, 2);
  assert.equal(simJson.summary.crossWindowLinkedPairs, 0);

  const benchJson = JSON.parse(runCli(['bench', '--window', '64', '--ops', '200', '--json']));
  assert.equal(benchJson.admitted, 200);
  assert.ok(benchJson.retainedBucketsAfterRun <= 2);
});
