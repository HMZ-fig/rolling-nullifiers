#!/usr/bin/env node
/**
 * rolling-nullifiers CLI
 *
 * Subcommands:
 *   cover     Inspect the exact Direct Dyadic label cover for a tick and window
 *   tag       Mint deterministic fixed equality labels for a request
 *   simulate  Simulate sliding-window traffic and check cross-window unlinkability
 *   bench     Micro-benchmark label derivation and admission throughput
 */

import { performance } from 'node:perf_hooks';
import {
  RollingRateLimiter,
  allCutsLowerBound,
  createRequestLabels,
  dyadicCover,
  generateSecret,
  sharedLabels,
  verifyDyadicInvariants,
} from '../src/index.mjs';

const VERSION = '1.0.0';

function printHelp() {
  console.log(`rolling-nullifiers v${VERSION} — Direct Dyadic exact rolling rate limits

Usage:
  rolling-nullifiers <command> [options]

Commands:
  cover      Inspect Direct Dyadic cover L(t) and optional pair overlap / invariant proof
  tag        Mint fixed equality labels for (secret, scope, tick, lane, window)
  simulate   Simulate sliding-window traffic, bucket eviction, and cross-window linkability
  bench      Benchmark label generation and admission throughput

Examples:
  rolling-nullifiers cover --window 64 --tick 127 --compare 128 --verify
  rolling-nullifiers tag --window 64 --tick 42 --secret demo-secret --lane 0
  rolling-nullifiers simulate --window 10 --quota 2 --ticks 0,3,9,10,11,13,20
  rolling-nullifiers bench --window 64 --ops 5000

Run "rolling-nullifiers <command> --help" for command-specific flags.`);
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith('-') && token.length === 2) {
      const aliasMap = {
        w: 'window',
        t: 'tick',
        q: 'quota',
        l: 'lane',
        s: 'scope',
        h: 'help',
        v: 'version',
        j: 'json',
      };
      const key = aliasMap[token[1]] ?? token[1];
      const next = argv[i + 1];
      if (key === 'help' || key === 'version' || key === 'json') {
        flags[key] = true;
      } else if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function parseIntFlag(value, name, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`--${name} must be an integer (received "${value}")`);
  }
  return n;
}

function runCover(flags, positional) {
  if (flags.help) {
    console.log(`Usage: rolling-nullifiers cover --window <W> --tick <t> [options]

Options:
  -w, --window <W>     Rolling window width W >= 1 (default: 64)
  -t, --tick <t>       Discrete tick index t >= 0 (default: 0)
      --compare <u>    Compare L(t) with L(u) and display shared labels
      --verify         Exhaustively verify exact rolling-cover invariants
      --horizon <N>    Verification horizon length (default: max(3*W, W+8))
  -j, --json           Output machine-readable JSON`);
    return;
  }

  const windowTicks = parseIntFlag(flags.window ?? positional[0], 'window', 64);
  const tick = parseIntFlag(flags.tick ?? positional[1], 'tick', 0);
  const cover = dyadicCover(tick, windowTicks);
  const bound = allCutsLowerBound(windowTicks);

  let comparison = null;
  if (flags.compare !== undefined) {
    const otherTick = parseIntFlag(flags.compare, 'compare');
    const shared = sharedLabels(tick, otherTick, windowTicks);
    comparison = {
      tickA: tick,
      tickB: otherTick,
      distance: Math.abs(otherTick - tick),
      withinWindow: Math.abs(otherTick - tick) < windowTicks,
      overlaps: shared.length > 0,
      sharedLabels: shared,
    };
  }

  let verification = null;
  if (flags.verify) {
    const horizon = parseIntFlag(flags.horizon, 'horizon', Math.max(windowTicks * 3, windowTicks + 8));
    verification = verifyDyadicInvariants(windowTicks, { horizon });
  }

  if (flags.json) {
    const serializableCover = {
      ...cover,
      labels: cover.labels.map((l) => ({ ...l, circuitLabel: l.circuitLabel.toString() })),
    };
    console.log(JSON.stringify({ cover: serializableCover, bound, comparison, verification }, null, 2));
    return;
  }

  console.log(`Direct Dyadic Cover — W=${windowTicks}, tick=${tick} (block=${cover.block}, offset=${cover.offset})`);
  console.log(
    `Load: ${cover.labelCount} labels (1 + ceil(log2(${windowTicks}))) | All-cuts lower bound: K >= ${bound.lowerBound}` +
      (bound.optimalByAllCuts ? ' [optimal]' : ''),
  );
  console.log('Labels:');
  for (const label of cover.labels) {
    if (label.kind === 'block') {
      console.log(`  [${label.slot}] ${label.id.padEnd(24)} (block=${label.block}, circuit=${label.circuitLabel})`);
    } else {
      console.log(
        `  [${label.slot}] ${label.id.padEnd(24)} (boundary=${label.boundary}, bit[${label.bitIndex}]=${label.bit}, prefix=${label.prefix}, circuit=${label.circuitLabel})`,
      );
    }
  }
  if (comparison) {
    console.log(
      `\nComparison t=${comparison.tickA} vs u=${comparison.tickB}: |t-u|=${comparison.distance} ` +
        `(${comparison.withinWindow ? '< W -> MUST OVERLAP' : '>= W -> MUST BE DISJOINT'})`,
    );
    console.log(
      `  Shared labels (${comparison.sharedLabels.length}): ` +
        (comparison.sharedLabels.length ? comparison.sharedLabels.join(', ') : '(none)'),
    );
  }
  if (verification) {
    console.log(
      `\nInvariant check (horizon=${verification.horizon}, pairs=${verification.pairsChecked}): ` +
        (verification.ok ? 'PASS' : `FAIL — ${verification.violation}`),
    );
    if (!verification.ok) process.exitCode = 1;
  }
}

function runTag(flags) {
  if (flags.help) {
    console.log(`Usage: rolling-nullifiers tag [options]

Options:
  -w, --window <W>       Rolling window width W >= 1 (default: 64)
  -t, --tick <t>         Discrete tick index t >= 0 (default: 0)
      --secret <str>     Client secret (use "auto" for random 32-byte hex; default: "demo-secret")
  -s, --scope <str>      Application scope (default: "default")
  -l, --lane <n>         Quota lane index >= 0 (default: 0)
      --encoding <fmt>   "hex" or "base64url" (default: "hex")
  -j, --json             Output machine-readable JSON`);
    return;
  }

  const windowTicks = parseIntFlag(flags.window, 'window', 64);
  const tick = parseIntFlag(flags.tick, 'tick', 0);
  const lane = parseIntFlag(flags.lane, 'lane', 0);
  const scope = String(flags.scope ?? 'default');
  const encoding = String(flags.encoding ?? 'hex');
  const rawSecret = flags.secret === undefined ? 'demo-secret' : String(flags.secret);
  const secret = rawSecret === 'auto' ? generateSecret() : rawSecret;

  const minted = createRequestLabels({
    secret,
    scope,
    tick,
    windowTicks,
    lane,
    encoding,
  });

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          tick: minted.tick,
          windowTicks: minted.windowTicks,
          scope: minted.scope,
          lane: minted.lane,
          block: minted.block,
          offset: minted.offset,
          labelCount: minted.labelCount,
          encoding: minted.encoding,
          labels: minted.labels.map((l, i) => ({
            slot: l.slot,
            id: l.id,
            tag: minted.tags[i],
          })),
          headers: {
            'x-rolling-tags': minted.tags.join(','),
            'x-rolling-tick': String(minted.tick),
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    `Fixed Equality Labels — W=${minted.windowTicks}, tick=${minted.tick}, scope="${minted.scope}", lane=${minted.lane} (${minted.labelCount} tags, ${minted.encoding})`,
  );
  if (rawSecret === 'auto') {
    console.log(`Generated secret: ${secret}`);
  }
  for (let i = 0; i < minted.tags.length; i++) {
    console.log(`  [${i}] ${minted.labels[i].id.padEnd(22)} -> ${minted.tags[i]}`);
  }
}

function runSimulate(flags) {
  if (flags.help) {
    console.log(`Usage: rolling-nullifiers simulate [options]

Options:
  -w, --window <W>          Rolling window width W >= 1 (default: 10)
  -q, --quota <K>           Max requests per rolling window >= 1 (default: 2)
      --ticks <t1,t2,...>   Comma-separated request ticks (default: auto boundary trace)
      --count <N>           Generate N evenly spaced ticks if --ticks is omitted
      --step <S>            Step between generated ticks (default: 3)
      --secret <str>        Client secret (default: "sim-secret")
  -s, --scope <str>         Scope string (default: "api")
      --lane <n>            Optional fixed lane to test single-lane occupancy
      --uniform-rejection   Emit uniform 400 "not accepted" replies on rejection
  -j, --json                Output machine-readable JSON`);
    return;
  }

  const windowTicks = parseIntFlag(flags.window, 'window', 10);
  const maxRequests = parseIntFlag(flags.quota, 'quota', 2);
  const secret = String(flags.secret ?? 'sim-secret');
  const scope = String(flags.scope ?? 'api');
  const fixedLane = flags.lane !== undefined ? parseIntFlag(flags.lane, 'lane') : undefined;
  const uniformRejection = Boolean(flags['uniform-rejection']);

  let ticks;
  if (flags.ticks !== undefined) {
    ticks = String(flags.ticks)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const v = Number(s);
        if (!Number.isSafeInteger(v) || v < 0) {
          throw new RangeError(`Invalid tick in --ticks: "${s}"`);
        }
        return v;
      });
  } else if (flags.count !== undefined) {
    const count = parseIntFlag(flags.count, 'count', 12);
    const step = parseIntFlag(flags.step, 'step', 3);
    ticks = Array.from({ length: count }, (_, i) => i * step);
  } else {
    // Default trace that exercises intra-window burst, exact W-1 reject, and W admit
    ticks = [0, 1, Math.max(2, windowTicks - 1), windowTicks, windowTicks + 1, windowTicks * 2];
  }

  const auditEvents = [];
  const limiter = new RollingRateLimiter({
    windowTicks,
    maxRequests,
    scope,
    uniformRejection,
    onAudit: (ev) => auditEvents.push(ev),
  });

  const acceptedRecords = [];
  const trace = [];

  for (const tick of ticks) {
    const reply = limiter.consume({ secret, scope, tick, lane: fixedLane });
    const internal = auditEvents.at(-1);
    if (internal.accepted) {
      acceptedRecords.push({ tick, lane: internal.lane, tags: new Set(internal.tags) });
    }
    trace.push({
      tick,
      accepted: internal.accepted,
      code: internal.code,
      lane: internal.lane ?? null,
      retryAfterTicks: internal.retryAfterTicks ?? null,
      publicStatus: reply.status ?? reply.publicReply.status,
      publicBody: (reply.body ?? reply.publicReply.body).trim(),
      retainedBuckets: limiter.store.stats(tick, windowTicks).retainedBuckets,
    });
  }

  // Cross-window same-lane unlinkability check across all accepted pairs with |t - u| >= W
  let crossWindowPairs = 0;
  let linkedCrossWindowPairs = 0;
  for (let i = 0; i < acceptedRecords.length; i++) {
    for (let j = i + 1; j < acceptedRecords.length; j++) {
      const a = acceptedRecords[i];
      const b = acceptedRecords[j];
      if (a.lane === b.lane && Math.abs(b.tick - a.tick) >= windowTicks) {
        crossWindowPairs++;
        const overlaps = [...b.tags].some((tag) => a.tags.has(tag));
        if (overlaps) linkedCrossWindowPairs++;
      }
    }
  }

  const summary = {
    windowTicks,
    maxRequests,
    labelCount: limiter.labelCount,
    uniformRejection,
    totalRequests: trace.length,
    accepted: trace.filter((r) => r.accepted).length,
    rejected: trace.filter((r) => !r.accepted).length,
    crossWindowSameLanePairs: crossWindowPairs,
    crossWindowLinkedPairs: linkedCrossWindowPairs,
    finalStats: limiter.stats(),
  };

  if (flags.json) {
    console.log(JSON.stringify({ summary, trace }, null, 2));
    return;
  }

  console.log(
    `Simulation — W=${windowTicks}, quota=${maxRequests}, labels/req=${limiter.labelCount}, uniformRejection=${uniformRejection}`,
  );
  console.log('tick   | decision | lane | status | reply        | buckets | detail');
  console.log('-------+----------+------+--------+--------------+---------+------------------');
  for (const row of trace) {
    const decisionStr = row.accepted ? 'ADMIT ' : 'REJECT';
    const laneStr = row.lane === null ? '-' : String(row.lane);
    const detail = row.accepted
      ? 'committed'
      : uniformRejection
        ? '(uniform hidden)'
        : `${row.code} (retry +${row.retryAfterTicks})`;
    console.log(
      `${String(row.tick).padEnd(6)} | ${decisionStr}   | ${laneStr.padEnd(4)} | ${String(row.publicStatus).padEnd(6)} | ${row.publicBody.padEnd(12)} | ${String(row.retainedBuckets).padEnd(7)} | ${detail}`,
    );
  }
  console.log(
    `\nSummary: ${summary.accepted}/${summary.totalRequests} admitted, ${summary.rejected} rejected | ` +
      `Cross-window same-lane tag links: ${linkedCrossWindowPairs}/${crossWindowPairs} | ` +
      `Retained buckets: ${summary.finalStats.retainedBuckets}, pruned buckets: ${summary.finalStats.prunedBuckets}`,
  );
}

function runBench(flags) {
  if (flags.help) {
    console.log(`Usage: rolling-nullifiers bench [options]

Options:
  -w, --window <W>   Rolling window width W >= 1 (default: 64)
      --ops <N>      Number of operations per benchmark phase (default: 5000)
  -j, --json         Output machine-readable JSON`);
    return;
  }

  const windowTicks = parseIntFlag(flags.window, 'window', 64);
  const ops = parseIntFlag(flags.ops, 'ops', 5000);
  const secret = 'benchmark-secret-key';

  // Phase 1: Fixed equality-label generation
  const tagStart = performance.now();
  const precomputed = new Array(ops);
  for (let i = 0; i < ops; i++) {
    precomputed[i] = createRequestLabels({
      secret,
      scope: 'bench',
      tick: i * windowTicks,
      windowTicks,
      lane: 0,
    }).tags;
  }
  const tagElapsedMs = performance.now() - tagStart;

  // Phase 2: Anonymous tag-index admission (with live expiry pruning)
  const limiter = new RollingRateLimiter({ windowTicks, maxRequests: 1 });
  const admitStart = performance.now();
  let admitted = 0;
  for (let i = 0; i < ops; i++) {
    const res = limiter.admitTags({ tags: precomputed[i], tick: i * windowTicks });
    if (res.accepted) admitted++;
  }
  const admitElapsedMs = performance.now() - admitStart;

  const result = {
    windowTicks,
    labelCount: limiter.labelCount,
    ops,
    admitted,
    retainedBucketsAfterRun: limiter.stats().retainedBuckets,
    prunedBuckets: limiter.stats().prunedBuckets,
    tagGeneration: {
      totalMs: Number(tagElapsedMs.toFixed(2)),
      opsPerSec: Math.round((ops / tagElapsedMs) * 1000),
      usPerOp: Number(((tagElapsedMs * 1000) / ops).toFixed(2)),
    },
    tagAdmission: {
      totalMs: Number(admitElapsedMs.toFixed(2)),
      opsPerSec: Math.round((ops / admitElapsedMs) * 1000),
      usPerOp: Number(((admitElapsedMs * 1000) / ops).toFixed(2)),
    },
  };

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Benchmark — W=${windowTicks} (${limiter.labelCount} labels/req), ops=${ops}`);
  console.log(
    `  Label generation: ${result.tagGeneration.opsPerSec.toLocaleString()} ops/s (${result.tagGeneration.usPerOp} us/op, ${result.tagGeneration.totalMs} ms)`,
  );
  console.log(
    `  Tag admission:    ${result.tagAdmission.opsPerSec.toLocaleString()} ops/s (${result.tagAdmission.usPerOp} us/op, ${result.tagAdmission.totalMs} ms)`,
  );
  console.log(
    `  Memory hygiene:   ${result.retainedBucketsAfterRun} retained bucket(s), ${result.prunedBuckets} pruned bucket(s)`,
  );
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp();
    return;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(VERSION);
    return;
  }

  const command = argv[0];
  const { flags, positional } = parseFlags(argv.slice(1));

  try {
    if (command === 'cover') runCover(flags, positional);
    else if (command === 'tag') runTag(flags);
    else if (command === 'simulate') runSimulate(flags);
    else if (command === 'bench') runBench(flags);
    else {
      console.error(`Unknown command: "${command}"\n`);
      printHelp();
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

main();
