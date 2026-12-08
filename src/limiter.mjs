/**
 * Exact rolling-window rate limiter backed by Direct Dyadic fixed equality labels,
 * pluggable memory storage with snapshot persistence, rejection-privacy response
 * projection, and Node HTTP / Express middleware.
 */

import { labelCount, validateTick, validateWindow } from './dyadic.mjs';
import {
  DEFAULT_DOMAIN,
  createRequestLabels,
  generateSecret,
  validateLane,
} from './nullifier.mjs';

const ACCEPTED_REPLY = Object.freeze({ status: 202, body: 'accepted\n' });
const REJECTED_REPLY = Object.freeze({ status: 400, body: 'not accepted\n' });
const UNAVAILABLE_REPLY = Object.freeze({ status: 503, body: 'unavailable\n' });

/**
 * Project an internal admission decision to a constant-shape public reply,
 * matching the paper's rejection-privacy response rule:
 *   - accepted -> 202 "accepted\n"
 *   - SERVICE_UNAVAILABLE / CLOCK_UNAVAILABLE -> 503 "unavailable\n"
 *   - all other rejections (rate conflict, invalid tags, stale tick, etc.) -> 400 "not accepted\n"
 *
 * @param {{ accepted: boolean, code?: string }} decision
 * @returns {Readonly<{ status: number, body: string }>}
 */
export function publicAdmissionReply(decision) {
  if (decision?.accepted) return ACCEPTED_REPLY;
  if (decision?.code === 'SERVICE_UNAVAILABLE' || decision?.code === 'CLOCK_UNAVAILABLE') {
    return UNAVAILABLE_REPLY;
  }
  return REJECTED_REPLY;
}

/**
 * In-memory dyadic bucket store with O(1) expired-block eviction and JSON snapshots.
 *
 * Tags are indexed by coarse block `floor(tick / W)`. For any tick t in block b,
 * only buckets `b - 1` and `b` (plus `b + 1` for non-monotonic queries) can hold
 * live tags within distance < W. All buckets `< b - 1` are provably expired and evicted.
 */
export class MemoryStore {
  /** @type {Map<number, Map<string, number>>} */
  #buckets = new Map();
  #lastTick = -1;
  #acceptedCount = 0;
  #rejectedCount = 0;
  #prunedBuckets = 0;
  #prunedTags = 0;

  get lastTick() { return this.#lastTick; }
  get acceptedCount() { return this.#acceptedCount; }
  get rejectedCount() { return this.#rejectedCount; }

  /**
   * Check whether any tag in `tags` matches a live accepted tag within |tick - u| < windowTicks.
   * @param {string[]} tags
   * @param {number} tick
   * @param {number} windowTicks
   * @returns {{ conflict: boolean, matchedTags: string[], latestConflictTick: number | null }}
   */
  hasConflict(tags, tick, windowTicks) {
    const block = Math.floor(tick / windowTicks);
    const matchedTags = [];
    let latestConflictTick = null;

    for (const candidateBlock of [block - 1, block, block + 1]) {
      if (candidateBlock < 0) continue;
      const bucket = this.#buckets.get(candidateBlock);
      if (!bucket) continue;
      for (const tag of tags) {
        const storedTick = bucket.get(tag);
        if (storedTick !== undefined && Math.abs(tick - storedTick) < windowTicks) {
          matchedTags.push(tag);
          if (latestConflictTick === null || storedTick > latestConflictTick) {
            latestConflictTick = storedTick;
          }
        }
      }
    }

    return {
      conflict: matchedTags.length > 0,
      matchedTags,
      latestConflictTick,
    };
  }

  /**
   * Record accepted tags into the bucket for `floor(tick / windowTicks)`.
   * @param {string[]} tags
   * @param {number} tick
   * @param {number} windowTicks
   */
  record(tags, tick, windowTicks) {
    const block = Math.floor(tick / windowTicks);
    let bucket = this.#buckets.get(block);
    if (!bucket) {
      bucket = new Map();
      this.#buckets.set(block, bucket);
    }
    for (const tag of tags) {
      const prev = bucket.get(tag);
      if (prev === undefined || tick > prev) {
        bucket.set(tag, tick);
      }
    }
    if (tick > this.#lastTick) {
      this.#lastTick = tick;
    }
    this.#acceptedCount++;
  }

  /**
   * Track a rejected decision without mutating stored tag buckets.
   */
  recordRejection() {
    this.#rejectedCount++;
  }

  /**
   * Evict all buckets strictly older than `block - 1` and remove expired entries
   * (`storedTick <= currentTick - windowTicks`) from bucket `block - 1`.
   * @param {number} currentTick
   * @param {number} windowTicks
   * @returns {{ prunedBuckets: number, prunedTags: number }}
   */
  prune(currentTick, windowTicks) {
    if (currentTick < 0) return { prunedBuckets: 0, prunedTags: 0 };
    const block = Math.floor(currentTick / windowTicks);
    const cutoff = currentTick - windowTicks;
    let bucketsRemoved = 0;
    let tagsRemoved = 0;

    for (const [bucketBlock, bucket] of this.#buckets.entries()) {
      if (bucketBlock < block - 1) {
        tagsRemoved += bucket.size;
        this.#buckets.delete(bucketBlock);
        bucketsRemoved++;
      } else if (bucketBlock === block - 1) {
        for (const [tag, storedTick] of bucket.entries()) {
          if (storedTick <= cutoff) {
            bucket.delete(tag);
            tagsRemoved++;
          }
        }
        if (bucket.size === 0) {
          this.#buckets.delete(bucketBlock);
          bucketsRemoved++;
        }
      }
    }

    this.#prunedBuckets += bucketsRemoved;
    this.#prunedTags += tagsRemoved;
    return { prunedBuckets: bucketsRemoved, prunedTags: tagsRemoved };
  }

  /**
   * Return store diagnostics and live tag counts at `referenceTick`.
   * @param {number} referenceTick
   * @param {number} windowTicks
   */
  stats(referenceTick, windowTicks) {
    const ref = referenceTick >= 0 ? referenceTick : this.#lastTick;
    let totalTags = 0;
    let liveTags = 0;
    for (const bucket of this.#buckets.values()) {
      totalTags += bucket.size;
      if (ref >= 0) {
        for (const storedTick of bucket.values()) {
          if (storedTick > ref - windowTicks) liveTags++;
        }
      }
    }
    return {
      retainedBuckets: this.#buckets.size,
      totalTags,
      liveTags,
      lastTick: this.#lastTick,
      acceptedCount: this.#acceptedCount,
      rejectedCount: this.#rejectedCount,
      prunedBuckets: this.#prunedBuckets,
      prunedTags: this.#prunedTags,
    };
  }

  /**
   * Reset all state in the store.
   */
  clear() {
    this.#buckets.clear();
    this.#lastTick = -1;
    this.#acceptedCount = 0;
    this.#rejectedCount = 0;
    this.#prunedBuckets = 0;
    this.#prunedTags = 0;
  }

  /**
   * Serialize store state to a plain JSON-safe snapshot.
   */
  toJSON() {
    const buckets = [...this.#buckets.entries()]
      .sort(([a], [b]) => a - b)
      .map(([block, entries]) => [block, [...entries.entries()]]);
    return {
      version: 1,
      lastTick: this.#lastTick,
      acceptedCount: this.#acceptedCount,
      rejectedCount: this.#rejectedCount,
      prunedBuckets: this.#prunedBuckets,
      prunedTags: this.#prunedTags,
      buckets,
    };
  }

  /**
   * Restore a MemoryStore from a snapshot created by `toJSON()`.
   * @param {ReturnType<MemoryStore['toJSON']>} snapshot
   * @returns {MemoryStore}
   */
  static fromJSON(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || snapshot.version !== 1) {
      throw new TypeError('Invalid MemoryStore snapshot (expected version 1)');
    }
    const store = new MemoryStore();
    store.#lastTick = Number.isSafeInteger(snapshot.lastTick) ? snapshot.lastTick : -1;
    store.#acceptedCount = Number.isSafeInteger(snapshot.acceptedCount) ? snapshot.acceptedCount : 0;
    store.#rejectedCount = Number.isSafeInteger(snapshot.rejectedCount) ? snapshot.rejectedCount : 0;
    store.#prunedBuckets = Number.isSafeInteger(snapshot.prunedBuckets) ? snapshot.prunedBuckets : 0;
    store.#prunedTags = Number.isSafeInteger(snapshot.prunedTags) ? snapshot.prunedTags : 0;
    if (!Array.isArray(snapshot.buckets)) {
      throw new TypeError('Invalid MemoryStore snapshot: buckets must be an array');
    }
    for (const [block, entries] of snapshot.buckets) {
      if (!Number.isSafeInteger(block) || block < 0 || !Array.isArray(entries)) {
        throw new TypeError('Invalid MemoryStore snapshot bucket entry');
      }
      const bucket = new Map();
      for (const [tag, tick] of entries) {
        if (typeof tag !== 'string' || !Number.isSafeInteger(tick) || tick < 0) {
          throw new TypeError('Invalid MemoryStore snapshot tag entry');
        }
        bucket.set(tag, tick);
      }
      store.#buckets.set(block, bucket);
    }
    return store;
  }
}

/**
 * Exact rolling-window rate limiter using Direct Dyadic fixed equality labels.
 *
 * Supports two complementary admission flows over the same dyadic tag index:
 *   1. Anonymous fixed-label admission: `admitTags({ tags, tick })` — the server
 *      never learns client identity or lane index.
 *   2. Managed quota admission: `consume({ secret, scope, tick, lane? })` — derives
 *      Direct Dyadic tags internally and enforces exact quota `maxRequests` (or exact
 *      single-lane occupancy when `lane` is specified).
 */
export class RollingRateLimiter {
  #windowTicks;
  #tickMs;
  #windowMs;
  #maxRequests;
  #labelCount;
  #scope;
  #uniformRejection;
  #autoPrune;
  #monotonic;
  #store;
  #clock;
  #domain;
  #encoding;
  #onAudit;

  /**
   * @param {{
   *   windowTicks?: number,
   *   windowMs?: number,
   *   tickMs?: number,
   *   maxRequests?: number,
   *   quota?: number,
   *   scope?: string,
   *   uniformRejection?: boolean,
   *   autoPrune?: boolean,
   *   monotonic?: boolean,
   *   store?: MemoryStore,
   *   clock?: () => number,
   *   domain?: string,
   *   encoding?: 'hex' | 'base64url',
   *   onAudit?: (decision: Record<string, unknown>) => void
   * }} options
   */
  constructor(options = {}) {
    const {
      windowTicks,
      windowMs,
      tickMs,
      maxRequests,
      quota,
      scope = 'default',
      uniformRejection = false,
      autoPrune = true,
      monotonic = false,
      store = new MemoryStore(),
      clock = () => Date.now(),
      domain = DEFAULT_DOMAIN,
      encoding = 'hex',
      onAudit = null,
    } = options;

    if (windowTicks === undefined && windowMs === undefined) {
      throw new RangeError('Either windowTicks or windowMs must be provided');
    }

    let resolvedTickMs;
    let resolvedWindowTicks;
    if (windowTicks !== undefined) {
      resolvedWindowTicks = validateWindow(windowTicks);
      resolvedTickMs = tickMs ?? 1000;
      if (!Number.isSafeInteger(resolvedTickMs) || resolvedTickMs < 1) {
        throw new RangeError(`tickMs must be a safe integer >= 1 (received ${resolvedTickMs})`);
      }
    } else {
      if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
        throw new RangeError(`windowMs must be a safe integer >= 1 (received ${windowMs})`);
      }
      resolvedTickMs = tickMs ?? 1;
      if (!Number.isSafeInteger(resolvedTickMs) || resolvedTickMs < 1) {
        throw new RangeError(`tickMs must be a safe integer >= 1 (received ${resolvedTickMs})`);
      }
      if (windowMs % resolvedTickMs !== 0) {
        throw new RangeError(`windowMs (${windowMs}) must be an exact multiple of tickMs (${resolvedTickMs})`);
      }
      resolvedWindowTicks = validateWindow(windowMs / resolvedTickMs);
    }

    const resolvedQuota = maxRequests ?? quota ?? 1;
    if (!Number.isSafeInteger(resolvedQuota) || resolvedQuota < 1) {
      throw new RangeError(`maxRequests must be a safe integer >= 1 (received ${resolvedQuota})`);
    }
    if (encoding !== 'hex' && encoding !== 'base64url') {
      throw new RangeError(`encoding must be "hex" or "base64url" (received ${encoding})`);
    }

    this.#windowTicks = resolvedWindowTicks;
    this.#tickMs = resolvedTickMs;
    this.#windowMs = resolvedWindowTicks * resolvedTickMs;
    this.#maxRequests = resolvedQuota;
    this.#labelCount = labelCount(resolvedWindowTicks);
    this.#scope = scope;
    this.#uniformRejection = Boolean(uniformRejection);
    this.#autoPrune = Boolean(autoPrune);
    this.#monotonic = Boolean(monotonic);
    this.#store = store;
    this.#clock = clock;
    this.#domain = domain;
    this.#encoding = encoding;
    this.#onAudit = typeof onAudit === 'function' ? onAudit : null;
  }

  get windowTicks() { return this.#windowTicks; }
  get tickMs() { return this.#tickMs; }
  get windowMs() { return this.#windowMs; }
  get maxRequests() { return this.#maxRequests; }
  get labelCount() { return this.#labelCount; }
  get scope() { return this.#scope; }
  get uniformRejection() { return this.#uniformRejection; }
  get store() { return this.#store; }

  /**
   * Convert a wall-clock millisecond timestamp into an integer tick index.
   * @param {number} [timestampMs]
   * @returns {number}
   */
  tickFromMs(timestampMs = this.#clock()) {
    if (!Number.isFinite(timestampMs) || timestampMs < 0) {
      throw new RangeError(`timestampMs must be a finite non-negative number (received ${timestampMs})`);
    }
    return Math.floor(timestampMs / this.#tickMs);
  }

  /**
   * Format an internal decision according to `uniformRejection` and emit audit callback.
   * @param {Record<string, unknown>} internal
   */
  #finalize(internal) {
    const reply = publicAdmissionReply(/** @type {{ accepted: boolean, code?: string }} */ (internal));
    if (!internal.accepted) {
      this.#store.recordRejection();
    }
    if (this.#onAudit) {
      this.#onAudit({ ...internal, publicReply: reply });
    }
    if (this.#uniformRejection) {
      return {
        accepted: Boolean(internal.accepted),
        status: reply.status,
        body: reply.body,
      };
    }
    return {
      ...internal,
      publicReply: reply,
    };
  }

  /**
   * Validate a tick and run optional auto-pruning.
   * @param {number} tick
   * @returns {string | null} Error code or null if valid.
   */
  #checkTick(tick) {
    if (!Number.isSafeInteger(tick) || tick < 0) {
      return 'INVALID_TICK';
    }
    if (this.#monotonic && this.#store.lastTick >= 0 && tick < this.#store.lastTick) {
      return 'STALE_TICK';
    }
    if (this.#autoPrune) {
      const pruneTick = Math.max(tick, this.#store.lastTick);
      this.#store.prune(pruneTick, this.#windowTicks);
    }
    return null;
  }

  /**
   * Anonymous fixed equality-label admission.
   * Checks whether any client-supplied tag conflicts with a live accepted tag
   * in the rolling window `(tick - W, tick]`. Rejected attempts never mutate state.
   *
   * @param {{ tags: string[], tick?: number }} params
   */
  admitTags({ tags, tick = this.tickFromMs() }) {
    const tickError = this.#checkTick(tick);
    if (tickError) {
      return this.#finalize({
        accepted: false,
        code: tickError,
        tick,
        windowTicks: this.#windowTicks,
        labelCount: this.#labelCount,
      });
    }

    if (
      !Array.isArray(tags) ||
      tags.length !== this.#labelCount ||
      tags.some((t) => typeof t !== 'string' || t.length === 0) ||
      new Set(tags).size !== tags.length
    ) {
      return this.#finalize({
        accepted: false,
        code: 'INVALID_TAGS',
        tick,
        block: Math.floor(tick / this.#windowTicks),
        windowTicks: this.#windowTicks,
        labelCount: this.#labelCount,
      });
    }

    const { conflict, matchedTags, latestConflictTick } = this.#store.hasConflict(
      tags,
      tick,
      this.#windowTicks,
    );

    const block = Math.floor(tick / this.#windowTicks);
    if (conflict) {
      const retryAfterTicks = Math.max(1, latestConflictTick + this.#windowTicks - tick);
      return this.#finalize({
        accepted: false,
        code: 'RATE_CONFLICT',
        tick,
        block,
        windowTicks: this.#windowTicks,
        labelCount: this.#labelCount,
        matchedTags,
        retryAfterTicks,
      });
    }

    this.#store.record(tags, tick, this.#windowTicks);
    return this.#finalize({
      accepted: true,
      code: 'ACCEPTED',
      tick,
      block,
      windowTicks: this.#windowTicks,
      labelCount: this.#labelCount,
      tagsCount: tags.length,
    });
  }

  /**
   * Alias for `admitTags` for concise paper-aligned calls.
   * @param {{ tags: string[], tick?: number }} params
   */
  admit(params) {
    return this.admitTags(params);
  }

  /**
   * Managed quota admission backed entirely by the Direct Dyadic tag index.
   *
   * - If `lane` is specified: tests only that exact lane (matching the paper's
   *   per-lane occupancy semantics where a busy lane rejects even if another lane is free).
   * - If `lane` is omitted: probes lanes `0 .. maxRequests - 1` and admits on the
   *   first open lane, enforcing an exact sliding-window quota of `maxRequests` per W ticks.
   *
   * @param {{
   *   secret: string | Uint8Array | Buffer,
   *   scope?: string,
   *   tick?: number,
   *   lane?: number
   * }} params
   */
  consume({ secret, scope = this.#scope, tick = this.tickFromMs(), lane }) {
    const tickError = this.#checkTick(tick);
    if (tickError) {
      return this.#finalize({
        accepted: false,
        code: tickError,
        tick,
        windowTicks: this.#windowTicks,
        labelCount: this.#labelCount,
      });
    }

    if (secret === undefined || secret === null || secret === '') {
      return this.#finalize({
        accepted: false,
        code: 'MISSING_IDENTITY',
        tick,
        windowTicks: this.#windowTicks,
        labelCount: this.#labelCount,
      });
    }

    const block = Math.floor(tick / this.#windowTicks);

    // Explicit single-lane mode
    if (lane !== undefined) {
      if (!Number.isSafeInteger(lane) || lane < 0 || lane >= this.#maxRequests) {
        return this.#finalize({
          accepted: false,
          code: 'INVALID_LANE',
          tick,
          block,
          windowTicks: this.#windowTicks,
          labelCount: this.#labelCount,
        });
      }
      const minted = createRequestLabels({
        secret,
        scope,
        tick,
        windowTicks: this.#windowTicks,
        lane,
        encoding: this.#encoding,
        domain: this.#domain,
      });
      const { conflict, matchedTags, latestConflictTick } = this.#store.hasConflict(
        minted.tags,
        tick,
        this.#windowTicks,
      );
      if (conflict) {
        const retryAfterTicks = Math.max(1, latestConflictTick + this.#windowTicks - tick);
        return this.#finalize({
          accepted: false,
          code: 'RATE_CONFLICT',
          tick,
          block,
          lane,
          windowTicks: this.#windowTicks,
          labelCount: this.#labelCount,
          matchedTags,
          retryAfterTicks,
        });
      }
      this.#store.record(minted.tags, tick, this.#windowTicks);
      return this.#finalize({
        accepted: true,
        code: 'ACCEPTED',
        tick,
        block,
        lane,
        windowTicks: this.#windowTicks,
        labelCount: this.#labelCount,
        tags: minted.tags,
      });
    }

    // Automatic lane-selection mode across 0 .. maxRequests - 1
    let earliestExpiryTick = Infinity;
    let firstMatchedTags = [];

    for (let candidateLane = 0; candidateLane < this.#maxRequests; candidateLane++) {
      const minted = createRequestLabels({
        secret,
        scope,
        tick,
        windowTicks: this.#windowTicks,
        lane: candidateLane,
        encoding: this.#encoding,
        domain: this.#domain,
      });
      const { conflict, matchedTags, latestConflictTick } = this.#store.hasConflict(
        minted.tags,
        tick,
        this.#windowTicks,
      );
      if (!conflict) {
        this.#store.record(minted.tags, tick, this.#windowTicks);
        return this.#finalize({
          accepted: true,
          code: 'ACCEPTED',
          tick,
          block,
          lane: candidateLane,
          windowTicks: this.#windowTicks,
          labelCount: this.#labelCount,
          tags: minted.tags,
        });
      }
      const laneExpiry = latestConflictTick + this.#windowTicks;
      if (laneExpiry < earliestExpiryTick) {
        earliestExpiryTick = laneExpiry;
        firstMatchedTags = matchedTags;
      }
    }

    const retryAfterTicks = Math.max(1, earliestExpiryTick - tick);
    return this.#finalize({
      accepted: false,
      code: 'RATE_CONFLICT',
      tick,
      block,
      windowTicks: this.#windowTicks,
      labelCount: this.#labelCount,
      matchedTags: firstMatchedTags,
      retryAfterTicks,
    });
  }

  /**
   * Explicitly prune expired dyadic buckets/tags relative to `tick`.
   * @param {number} [tick]
   */
  prune(tick = this.#store.lastTick) {
    if (tick < 0) return { prunedBuckets: 0, prunedTags: 0 };
    validateTick(tick);
    return this.#store.prune(tick, this.#windowTicks);
  }

  /**
   * Return store statistics and active limiter configuration.
   * @param {number} [referenceTick]
   */
  stats(referenceTick = this.#store.lastTick) {
    return {
      windowTicks: this.#windowTicks,
      tickMs: this.#tickMs,
      windowMs: this.#windowMs,
      maxRequests: this.#maxRequests,
      labelCount: this.#labelCount,
      scope: this.#scope,
      uniformRejection: this.#uniformRejection,
      ...this.#store.stats(referenceTick, this.#windowTicks),
    };
  }

  /**
   * Export limiter configuration and store state to a JSON-serializable snapshot.
   */
  toJSON() {
    return {
      version: 1,
      config: {
        windowTicks: this.#windowTicks,
        tickMs: this.#tickMs,
        maxRequests: this.#maxRequests,
        scope: this.#scope,
        uniformRejection: this.#uniformRejection,
        autoPrune: this.#autoPrune,
        monotonic: this.#monotonic,
        domain: this.#domain,
        encoding: this.#encoding,
      },
      store: this.#store.toJSON(),
    };
  }

  /**
   * Restore a RollingRateLimiter from a snapshot produced by `toJSON()`.
   * @param {ReturnType<RollingRateLimiter['toJSON']>} snapshot
   * @param {Partial<ConstructorParameters<typeof RollingRateLimiter>[0]>} [overrides]
   * @returns {RollingRateLimiter}
   */
  static fromJSON(snapshot, overrides = {}) {
    if (!snapshot || typeof snapshot !== 'object' || snapshot.version !== 1 || !snapshot.config) {
      throw new TypeError('Invalid RollingRateLimiter snapshot (expected version 1)');
    }
    const store = MemoryStore.fromJSON(snapshot.store);
    return new RollingRateLimiter({
      ...snapshot.config,
      ...overrides,
      store,
    });
  }
}

/**
 * Parse a `x-rolling-tags` header value (comma-separated strings or JSON string array).
 * @param {string | string[] | undefined} raw
 * @returns {string[] | null}
 */
function parseTagsHeader(raw) {
  if (raw === undefined) return null;
  const value = Array.isArray(raw) ? raw.join(',') : String(raw).trim();
  if (!value) return [];
  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

/**
 * Create a Node `http` / Express-compatible middleware enforcing Direct Dyadic
 * rolling rate limits.
 *
 * Modes:
 *   - `auto` (default): if `x-rolling-tags` header is present, runs anonymous
 *     fixed-label verification (`admitTags`); otherwise derives tags from
 *     `keyGenerator(req)` + `hmacSecret` via `consume(...)`.
 *   - `tags`: strictly requires client-supplied `x-rolling-tags`.
 *   - `key`: always uses `keyGenerator(req)` + `hmacSecret`.
 *
 * When `uniformRejection: true` (default), every admission failure responds with
 * the constant-shape reply `HTTP 400 "not accepted\n"` to avoid leaking rejection
 * cause or lane occupancy.
 *
 * @param {{
 *   limiter?: RollingRateLimiter,
 *   windowTicks?: number,
 *   windowMs?: number,
 *   tickMs?: number,
 *   maxRequests?: number,
 *   quota?: number,
 *   scope?: string,
 *   mode?: 'auto' | 'tags' | 'key',
 *   uniformRejection?: boolean,
 *   tagsHeader?: string,
 *   tickHeader?: string,
 *   laneHeader?: string,
 *   maxClockSkewTicks?: number,
 *   hmacSecret?: string | Uint8Array | Buffer,
 *   keyGenerator?: (req: import('node:http').IncomingMessage) => string,
 *   clock?: () => number,
 *   onDecision?: (decision: Record<string, unknown>, req: unknown, res: unknown) => void,
 *   onReject?: (decision: Record<string, unknown>, req: unknown, res: unknown) => void
 * }} [options]
 */
export function createHttpMiddleware(options = {}) {
  const {
    limiter: existingLimiter,
    mode = 'auto',
    uniformRejection = true,
    tagsHeader = 'x-rolling-tags',
    tickHeader = 'x-rolling-tick',
    laneHeader = 'x-rolling-lane',
    maxClockSkewTicks = 0,
    hmacSecret = generateSecret(),
    keyGenerator = (req) =>
      String(req.headers?.['x-api-key'] ?? req.socket?.remoteAddress ?? 'anonymous'),
    onDecision = null,
    onReject = null,
    ...limiterOptions
  } = options;

  if (!['auto', 'tags', 'key'].includes(mode)) {
    throw new RangeError(`mode must be "auto", "tags", or "key" (received ${mode})`);
  }

  // Keep internal diagnostics on the limiter and project HTTP responses here.
  const limiter = existingLimiter ?? new RollingRateLimiter({
    windowTicks: limiterOptions.windowTicks,
    windowMs: limiterOptions.windowMs ?? (limiterOptions.windowTicks === undefined ? 60_000 : undefined),
    tickMs: limiterOptions.tickMs,
    maxRequests: limiterOptions.maxRequests ?? limiterOptions.quota ?? 10,
    scope: limiterOptions.scope ?? 'http',
    uniformRejection: false,
    autoPrune: limiterOptions.autoPrune ?? true,
    monotonic: limiterOptions.monotonic ?? false,
    store: limiterOptions.store,
    clock: limiterOptions.clock,
    domain: limiterOptions.domain,
    encoding: limiterOptions.encoding,
    onAudit: limiterOptions.onAudit,
  });

  const normalizedTagsHeader = tagsHeader.toLowerCase();
  const normalizedTickHeader = tickHeader.toLowerCase();
  const normalizedLaneHeader = laneHeader.toLowerCase();

  /**
   * @param {import('node:http').IncomingMessage & { rollingNullifier?: unknown }} req
   * @param {import('node:http').ServerResponse} res
   * @param {(err?: unknown) => void} [next]
   */
  function rollingNullifierMiddleware(req, res, next) {
    const serverTick = limiter.tickFromMs();
    const rawTags = req.headers?.[normalizedTagsHeader];
    const rawTick = req.headers?.[normalizedTickHeader];
    const rawLane = req.headers?.[normalizedLaneHeader];

    let tick = serverTick;
    let tickError = null;
    if (rawTick !== undefined) {
      const parsedTick = Number(Array.isArray(rawTick) ? rawTick[0] : rawTick);
      if (!Number.isSafeInteger(parsedTick) || parsedTick < 0) {
        tickError = 'INVALID_TICK';
      } else if (Math.abs(parsedTick - serverTick) > maxClockSkewTicks) {
        tickError = 'TICK_MISMATCH';
      } else {
        tick = parsedTick;
      }
    }

    let decision;
    if (tickError) {
      decision = {
        accepted: false,
        code: tickError,
        tick,
        windowTicks: limiter.windowTicks,
        labelCount: limiter.labelCount,
        publicReply: publicAdmissionReply({ accepted: false, code: tickError }),
      };
      limiter.store.recordRejection();
    } else {
      const useTags = mode === 'tags' || (mode === 'auto' && rawTags !== undefined);
      if (useTags) {
        const parsedTags = parseTagsHeader(rawTags);
        decision = limiter.admitTags({ tags: parsedTags ?? [], tick });
      } else {
        const clientKey = keyGenerator(req);
        let lane;
        if (rawLane !== undefined) {
          const parsedLane = Number(Array.isArray(rawLane) ? rawLane[0] : rawLane);
          lane = Number.isSafeInteger(parsedLane) ? parsedLane : -1;
        }
        const compositeSecret = `${typeof hmacSecret === 'string' ? hmacSecret : Buffer.from(hmacSecret).toString('hex')}:${clientKey}`;
        decision = limiter.consume({
          secret: compositeSecret,
          scope: limiter.scope,
          tick,
          lane,
        });
      }
    }

    req.rollingNullifier = decision;
    if (typeof onDecision === 'function') {
      onDecision(decision, req, res);
    }

    if (decision.accepted) {
      if (typeof next === 'function') {
        next();
      }
      return true;
    }

    if (typeof onReject === 'function') {
      onReject(decision, req, res);
      return false;
    }

    if (uniformRejection) {
      const reply = publicAdmissionReply(decision);
      res.statusCode = reply.status;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(reply.body);
      return false;
    }

    const isRateConflict = decision.code === 'RATE_CONFLICT';
    res.statusCode = isRateConflict ? 429 : 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (isRateConflict && Number.isFinite(decision.retryAfterTicks)) {
      const retrySeconds = Math.max(1, Math.ceil((decision.retryAfterTicks * limiter.tickMs) / 1000));
      res.setHeader('Retry-After', String(retrySeconds));
    }
    res.end(
      JSON.stringify({
        error: decision.code ?? 'REJECTED',
        windowTicks: limiter.windowTicks,
        ...(decision.retryAfterTicks !== undefined
          ? { retryAfterTicks: decision.retryAfterTicks }
          : {}),
      }),
    );
    return false;
  }

  rollingNullifierMiddleware.limiter = limiter;
  return rollingNullifierMiddleware;
}

export { validateLane };
