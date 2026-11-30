import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { sha } from '../src/wire.mjs';

const benchPath = new URL('./long-lived-results.json', import.meta.url);
const testPath = new URL('../test/relay-v4-results.json', import.meta.url);
const benchBytes = readFileSync(benchPath);
const testBytes = readFileSync(testPath);
const bench = JSON.parse(benchBytes);
const test = JSON.parse(testBytes);
assert(bench.complete && bench.trials.length === 8);
assert.equal(test.crashes.length, 3);
assert(test.retick.sameMessageAndNonce);
assert(test.differential.requests >= 200 && test.differential.requests === test.differential.agreement);

const f = (n, d = 2) => n.toFixed(d);
const integer = n => n.toLocaleString('en-US');
const mib = n => f(n / (2 ** 20), 2);
const row = values => '| ' + values.join(' | ') + ' |';
const label = trial => (trial.mode === 'dyadic' ? 'Direct Dyadic' : 'Aligned RLN') + ' ' + integer(trial.width);
const distribution = values => {
  const sorted = [...values].sort((x, y) => x - y);
  if (!sorted.length) return [null, null, null];
  return [0.5, 0.95, 0.99].map(q => sorted[Math.ceil(q * sorted.length) - 1]);
};
const triple = stats => [stats.p50, stats.p95, stats.p99].map(x => f(x)).join(' / ');
const compact = values => values.map(x => f(x)).join(' / ');
const sampleMean = values => {
  const m = values.reduce((acc, n) => acc + n, 0) / values.length;
  const sd = Math.sqrt(values.reduce((acc, n) => acc + (n - m) ** 2, 0) / (values.length - 1));
  return f(m) + ' ± ' + f(sd);
};

const lines = [
  'Host ' + bench.environment.cpu + ', Node ' + bench.environment.node + ', ' + bench.environment.logicalCpus + ' logical CPUs.',
  'Trial order was ' + bench.trials.map(item => label(item) + ' round ' + (item.round + 1)).join(', ') + '.',
  '',
  '| Trial | Requests | Accept / reject | Real Groth16 | Requests/s | Accepts/s | Rejects/s | E2E P50 / P95 / P99 ms |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];
let requests = 0;
let proofs = 0;
for (const trial of bench.trials) {
  assert(trial.requests >= 2400 && trial.accepts >= 2000);
  assert.equal(trial.rawClient.length, trial.requests);
  assert.equal(trial.rawServer.length, trial.requests);
  assert.equal(trial.matchedOracle, trial.requests);
  assert.deepEqual(distribution(trial.rawClient.map(record => record.rttMs)),
    [trial.endToEndMs.p50, trial.endToEndMs.p95, trial.endToEndMs.p99]);
  assert.equal(trial.realGroth16, trial.rawServer.filter(sample => sample.groth16Ms !== undefined).length);
  assert.equal(trial.pressure.rejectedBeforeRead, 4);
  assert.equal(trial.pressure.groth16Calls, 0);
  assert.equal(trial.maximumAdmitted, 8);
  assert.equal(trial.rotations.length, 1);
  for (const hit of trial.proofBatchDigests) {
    const path = new URL('../' + hit.file, import.meta.url);
    assert.equal(hit.sha256, sha(readFileSync(path)).toString('hex'));
  }
  requests += trial.requests;
  proofs += trial.realGroth16;
  lines.push(row([label(trial) + ' R' + (trial.round + 1), integer(trial.requests),
    integer(trial.accepts) + ' / ' + integer(trial.rejects), integer(trial.realGroth16), f(trial.requestPerSecond),
    f(trial.acceptPerSecond), f(trial.rejectPerSecond), triple(trial.endToEndMs)]));
}
const reference = bench.trials.find(trial => trial.mode === 'dyadic');
lines.push('', 'Across the eight continuous histories the driver checked ' + integer(requests) + ' timed HTTPS requests and ' +
  integer(proofs) + ' real Groth16 calls. Each profile shipped ' + integer(reference.uniquePlannedProofs) +
  ' distinct proof statements. Each timed trial used ' + integer(reference.distinctProofInputsUsed) +
  ' of them, holding one fresh statement aside for the separate crash experiment. Some attempts were rejected before proof ' +
  'verification. The honest registry had ' + integer(bench.methodology.registryCapacity) + ' committed leaves and each trial exercised ' +
  reference.credentialCount + ' distinct credentials.',
  '', '| Attempt type | Requests per trial |',
  '| --- | ---: |');
for (const [kind, count] of Object.entries(reference.kindCounts)) lines.push(row([kind, integer(count)]));
lines.push('', 'Each trial also issued one authenticated rotation through private control. The 128 revoked-root probes ' +
  'are part of the HTTPS stream. They are not 128 separate rotations.',
  '', '| Profile | Requests/s mean ± SD | E2E P50 mean ± SD ms | P95 mean ± SD ms | P99 mean ± SD ms |',
  '| --- | ---: | ---: | ---: | ---: |');
const groups = [];
for (const width of [64, 65536]) for (const mode of ['dyadic', 'aligned']) {
  const pair = bench.trials.filter(t => t.width === width && t.mode === mode);
  assert.equal(pair.length, 2);
  groups.push(pair);
  lines.push(row([label(pair[0]), sampleMean(pair.map(t => t.requestPerSecond)),
    ...['p50', 'p95', 'p99'].map(q => sampleMean(pair.map(t => t.endToEndMs[q])))]));
}
lines.push('', 'The dispersion is sample standard deviation over two runs per profile. The counterbalanced schedule limits ' +
  'confounding from persistent run order but two samples do not identify a causal performance difference.',
  '', '| Profile | Stage | Samples | P50 / P95 / P99 ms |',
  '| --- | --- | ---: | ---: |');
const names = { ingressMs: 'Read admitted HTTPS body', queueMs: 'Wait for sequencer', bindingMs: 'Decode, message/nonce check and tick',
  signingMs: 'Ed25519 signing', subgroupMs: 'Decode proof and subgroup checks', groth16Ms: 'Groth16 verification',
  walMs: 'WAL append, fsync and apply', checkpointMs: 'Checkpoint', outboxMs: 'Feed fsync and WAL acknowledgement',
  serverMs: 'Server handler through reply' };
for (const pair of groups) {
  const first = label(pair[0]);
  const client = pair.flatMap(t => t.rawClient);
  for (const [stage, samples] of [['New TLS handshake', client.filter(x => x.freshTls).map(x => x.handshakeMs)],
    ['Accepted E2E', client.filter(x => x.status === 202).map(x => x.rttMs)],
    ['Rejected E2E', client.filter(x => x.status === 400).map(x => x.rttMs)]]) {
    lines.push(row([first, stage, integer(samples.length), compact(distribution(samples))]));
  }
  for (const [stage, description] of Object.entries(names)) {
    const samples = pair.flatMap(t => t.rawServer.map(r => r[stage])).filter(x => x !== undefined);
    lines.push(row([first, description, integer(samples.length), compact(distribution(samples))]));
  }
}
lines.push('', 'Each stage row pools the recorded durations from two replicates. Rejected proof-point decoding contributes to E2E ' +
  'latency and has no standalone subgroup sample. TLS handshakes are fresh ' +
  'connection samples and keep-alive requests do not repeat them. The wall-clock request rate includes wave control, and the ' +
  'end-to-end latency includes client transport and queueing. Median component times do not add to the end-to-end median.',
  '', '| Trial | Peak live tags | Peak live receipts | Final / sampled peak snapshot KiB | WAL MiB | Feed MiB | Peak sampled RSS MiB | Pressure 503 P50 ms |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const trial of bench.trials) {
  const files = trial.finalStorage;
  const maxSnapshot = Math.max(...trial.storageTimeline.map(x => x.storage['snapshot.json']));
  lines.push(row([label(trial) + ' R' + (trial.round + 1), integer(trial.peakLiveTags), integer(trial.peakLiveReceipts),
    f(files['snapshot.json'] / 1024, 1) + ' / ' + f(maxSnapshot / 1024, 1), mib(files['events.wal']),
    mib(files['public_feed.ndjson']), mib(trial.peakRssBytes), f(trial.pressure.latencyMs.p50)]));
}
lines.push('', 'Every pressure probe returned 503 for all four excess packets without an order signature, Groth16 call or commit. ' +
  'Receipt and snapshot measurements are sampled at wave boundaries. The raw timeline shows decreases after old windows expire.',
  '', '### Live recovery and privacy checks', '',
  '| Test interruption | Feed rows before restart | Pending | Pushed / deduplicated on restart | Feed rows after retry |',
  '| --- | ---: | ---: | ---: | ---: |');
for (const conflict of test.crashes) {
  lines.push(row([conflict.interruption, conflict.feedBeforeRestart, conflict.startup.pending,
    conflict.startup.pushed + ' / ' + conflict.startup.deduplicated, conflict.feedAfterRetry]));
}
const recovery = bench.trials.find(item => item.recovery)?.recovery;
assert(recovery?.exactOnce && recovery.pendingDelivered === 1);
lines.push('', '| Separate accept-heavy recovery | Accepted recovered | WAL frames replayed | Store + feed reopen ms | Pending drain ms |',
  '| --- | ---: | ---: | ---: | ---: |');
for (const run of recovery.runs) {
  assert(run.acceptedRecovered >= 2000 && run.afterCount === run.beforeCount + 1);
  lines.push(row([run.kind, integer(run.acceptedRecovered), integer(run.replayed), f(run.reopenMs), f(run.drainMs)]));
}
lines.push('', 'The heavy crash happened after fsync of an additional genuine accept and before any feed write for that item. ' +
  'A private copy of the same crashed WAL and feed without its checkpoint measures full replay. The original store measures ' +
  'checkpoint-assisted replay. Both recovered the same pending item exactly once and a TLS retry did not trigger Groth16. ' +
  'The recovery timings exclude spawning Node and constructing its curve engine.',
  '', 'The deterministic mixed conformance history agreed on ' + test.differential.agreement + ' of ' + test.differential.requests +
  ' requests and recovered twice mid-stream. It published ' + test.differential.acceptedFeedRows +
  ' expected rows and checked ' + test.differential.checkedTagEncodings +
  ' candidate tag encodings for unintended exposure. Separate cases verified mutation resistance, binding and backpressure with ' +
  'zero Groth16 calls, independent twist subgroup rejection, same-tick revocation, TTL and deferred checkpoint status.',
  '', 'The simpler capacity-only FIFO found zero violations in the accepted history. It would have permitted ' +
  test.differential.capacityOnlyWouldPermitLaneConflicts +
  ' same-lane failures with a free lane available. This separates rolling capacity from the prover’s lane choice.',
  '', 'A same-lane submission at tick ' + test.retick.rejectedAt + ' conflicted. After the tick advanced to ' +
  test.retick.freshTick + ', resubmitting its old proof stopped before signing. Generating a new proof online for the same ' +
  'message and nonce took ' + f(test.retick.regenerationMs) + ' ms in that run. Only the correctly reticked submission was published.',
  '', '| Frozen numeric input | SHA-256 |', '| --- | --- |',
  row(['bench/long-lived-results.json', sha(benchBytes).toString('hex')]),
  row(['test/relay-v4-results.json', sha(testBytes).toString('hex')]), '');

const markdown = new URL('../SYSTEM-EVAL-V4-REPORT.md', import.meta.url);
const template = readFileSync(markdown, 'utf8');
const marker = /<!-- RESULTS_BEGIN -->[\s\S]*?<!-- RESULTS_END -->/;
assert(marker.test(template));
writeFileSync(markdown, template.replace(marker, '<!-- RESULTS_BEGIN -->\n' + lines.join('\n') + '\n<!-- RESULTS_END -->'));
console.log('Rendered v4 report from the two exact JSON inputs.');
