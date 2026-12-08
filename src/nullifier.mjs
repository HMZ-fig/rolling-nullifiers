/**
 * Deterministic domain-separated fixed equality-label generator.
 *
 * Uses Node.js built-in HMAC-SHA256 in a two-stage PRF matching the paper's
 * key/tag separation:
 *   laneKey = HMAC-SHA256(secret, frame(domain + "/lane-key") || frame(scope) || frame(lane))
 *   tag_i   = HMAC-SHA256(laneKey, frame(domain + "/tag") || frame(windowTicks) || frame(label_i))
 *
 * The exact same binary framing is mirrored in demo/index.html using Web Crypto
 * SubtleCrypto HMAC-SHA256 so browser and Node.js tags match byte-for-byte.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { dyadicCover, validateTick, validateWindow } from './dyadic.mjs';

export const DEFAULT_DOMAIN = 'rolling-nullifiers/v1';

const VALID_ENCODINGS = new Set(['hex', 'base64url', 'buffer']);

/**
 * Convert a string or byte array into a Buffer.
 * @param {string | Uint8Array | Buffer} value
 * @param {string} name
 * @returns {Buffer}
 */
function toBytes(value, name) {
  if (typeof value === 'string') {
    return Buffer.from(value, 'utf8');
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`${name} must be a string or Uint8Array`);
}

/**
 * Length-prefixed canonical framing: uint32be(byteLength) || bytes.
 * Prevents concatenation ambiguity across variable-length fields.
 * @param {string | Uint8Array | Buffer} part
 * @returns {Buffer}
 */
export function framePart(part) {
  const bytes = toBytes(part, 'part');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(bytes.length, 0);
  return Buffer.concat([header, bytes]);
}

/**
 * Validate lane / quota slot index (non-negative safe integer).
 * @param {number} lane
 * @returns {number}
 */
export function validateLane(lane) {
  if (!Number.isSafeInteger(lane) || lane < 0) {
    throw new RangeError(`lane must be a non-negative safe integer (received ${lane})`);
  }
  return lane;
}

/**
 * Resolve optional encoding name.
 * @param {string} encoding
 * @returns {'hex' | 'base64url' | 'buffer'}
 */
function validateEncoding(encoding) {
  if (!VALID_ENCODINGS.has(encoding)) {
    throw new RangeError(`encoding must be one of "hex", "base64url", "buffer" (received ${encoding})`);
  }
  return /** @type {'hex' | 'base64url' | 'buffer'} */ (encoding);
}

/**
 * Generate a fresh cryptographically random client secret (hex-encoded).
 * @param {number} [bytes=32]
 * @returns {string}
 */
export function generateSecret(bytes = 32) {
  if (!Number.isSafeInteger(bytes) || bytes < 16) {
    throw new RangeError(`bytes must be a safe integer >= 16 (received ${bytes})`);
  }
  return randomBytes(bytes).toString('hex');
}

/**
 * Derive a 32-byte per-(secret, scope, lane) PRF key via HMAC-SHA256.
 * @param {{
 *   secret: string | Uint8Array | Buffer,
 *   scope?: string | Uint8Array | Buffer,
 *   lane?: number,
 *   quotaSlot?: number,
 *   domain?: string
 * }} params
 * @returns {Buffer}
 */
export function deriveLaneKey({
  secret,
  scope = 'default',
  lane,
  quotaSlot,
  domain = DEFAULT_DOMAIN,
}) {
  if (secret === undefined || secret === null || secret === '') {
    throw new TypeError('secret must be a non-empty string or Uint8Array');
  }
  const secretBytes = toBytes(secret, 'secret');
  if (secretBytes.length === 0) {
    throw new TypeError('secret must not be empty');
  }
  const resolvedLane = validateLane(lane ?? quotaSlot ?? 0);
  const scopeBytes = toBytes(scope, 'scope');
  const domainTag = `${domain}/lane-key`;

  const hmac = createHmac('sha256', secretBytes);
  hmac.update(framePart(domainTag));
  hmac.update(framePart(scopeBytes));
  hmac.update(framePart(String(resolvedLane)));
  return hmac.digest();
}

/**
 * Derive one fixed equality label tag from a lane key and dyadic label ID.
 * @param {{
 *   laneKey: Uint8Array | Buffer,
 *   labelId: string,
 *   windowTicks: number,
 *   encoding?: 'hex' | 'base64url' | 'buffer',
 *   domain?: string
 * }} params
 * @returns {string | Buffer}
 */
export function deriveEqualityLabel({
  laneKey,
  labelId,
  windowTicks,
  encoding = 'hex',
  domain = DEFAULT_DOMAIN,
}) {
  validateWindow(windowTicks);
  const fmt = validateEncoding(encoding);
  if (typeof labelId !== 'string' || labelId.length === 0) {
    throw new TypeError('labelId must be a non-empty string');
  }
  const keyBytes = toBytes(laneKey, 'laneKey');
  const domainTag = `${domain}/tag`;

  const hmac = createHmac('sha256', keyBytes);
  hmac.update(framePart(domainTag));
  hmac.update(framePart(String(windowTicks)));
  hmac.update(framePart(labelId));
  const digest = hmac.digest();
  return fmt === 'buffer' ? digest : digest.toString(fmt);
}

/**
 * Mint the complete Direct Dyadic fixed equality-label vector for a request at tick `tick`.
 *
 * Any two calls with the same `(secret, scope, lane, windowTicks, domain)` produce:
 *   - at least one identical tag iff `|tickA - tickB| < windowTicks`
 *   - zero overlapping tags iff `|tickA - tickB| >= windowTicks`
 *
 * @param {{
 *   secret: string | Uint8Array | Buffer,
 *   scope?: string | Uint8Array | Buffer,
 *   tick: number,
 *   windowTicks: number,
 *   lane?: number,
 *   quotaSlot?: number,
 *   encoding?: 'hex' | 'base64url' | 'buffer',
 *   domain?: string
 * }} params
 */
export function createRequestLabels({
  secret,
  scope = 'default',
  tick,
  windowTicks,
  lane,
  quotaSlot,
  encoding = 'hex',
  domain = DEFAULT_DOMAIN,
}) {
  validateTick(tick);
  validateWindow(windowTicks);
  const resolvedLane = validateLane(lane ?? quotaSlot ?? 0);
  const fmt = validateEncoding(encoding);

  const cover = dyadicCover(tick, windowTicks);
  const laneKey = deriveLaneKey({ secret, scope, lane: resolvedLane, domain });
  const tags = cover.labels.map((entry) =>
    deriveEqualityLabel({
      laneKey,
      labelId: entry.id,
      windowTicks,
      encoding: fmt,
      domain,
    }),
  );

  return {
    tick,
    windowTicks,
    scope: typeof scope === 'string' ? scope : Buffer.from(scope).toString('hex'),
    lane: resolvedLane,
    block: cover.block,
    offset: cover.offset,
    labelCount: cover.labelCount,
    labels: cover.labels,
    tags,
    encoding: fmt,
  };
}

/**
 * Client-side wallet helper that tracks local lane expiry timestamps so a client
 * can mint offline fixed equality labels without revealing identity or lane index
 * to the server.
 */
export class RollingClient {
  #secret;
  #scope;
  #windowTicks;
  #maxRequests;
  #encoding;
  #domain;
  #laneLastAccepted;

  /**
   * @param {{
   *   secret?: string | Uint8Array | Buffer,
   *   scope?: string | Uint8Array | Buffer,
   *   windowTicks: number,
   *   maxRequests?: number,
   *   quota?: number,
   *   encoding?: 'hex' | 'base64url',
   *   domain?: string
   * }} options
   */
  constructor({
    secret = generateSecret(),
    scope = 'default',
    windowTicks,
    maxRequests,
    quota,
    encoding = 'hex',
    domain = DEFAULT_DOMAIN,
  }) {
    validateWindow(windowTicks);
    const lanes = maxRequests ?? quota ?? 1;
    if (!Number.isSafeInteger(lanes) || lanes < 1) {
      throw new RangeError(`maxRequests must be a safe integer >= 1 (received ${lanes})`);
    }
    if (encoding === 'buffer') {
      throw new RangeError('RollingClient requires string encoding ("hex" or "base64url")');
    }
    validateEncoding(encoding);

    this.#secret = secret;
    this.#scope = scope;
    this.#windowTicks = windowTicks;
    this.#maxRequests = lanes;
    this.#encoding = encoding;
    this.#domain = domain;
    this.#laneLastAccepted = new Array(lanes).fill(-Infinity);
  }

  get windowTicks() { return this.#windowTicks; }
  get maxRequests() { return this.#maxRequests; }

  /**
   * Return lane indices expected to be open at `tick` based on locally recorded accepts.
   * @param {number} tick
   * @returns {number[]}
   */
  availableLanes(tick) {
    validateTick(tick);
    const open = [];
    for (let lane = 0; lane < this.#maxRequests; lane++) {
      if (this.#laneLastAccepted[lane] <= tick - this.#windowTicks) {
        open.push(lane);
      }
    }
    return open;
  }

  /**
   * Prepare fixed equality labels and ready-to-send HTTP headers for `tick`.
   * If `lane` is omitted, selects the first locally open lane (or falls back to lane 0).
   *
   * @param {{ tick: number, lane?: number, markAccepted?: boolean }} params
   */
  prepareRequest({ tick, lane, markAccepted = false }) {
    validateTick(tick);
    let chosenLane;
    if (lane !== undefined) {
      chosenLane = validateLane(lane);
      if (chosenLane >= this.#maxRequests) {
        throw new RangeError(`lane ${chosenLane} exceeds maxRequests (${this.#maxRequests})`);
      }
    } else {
      const open = this.availableLanes(tick);
      chosenLane = open.length > 0 ? open[0] : 0;
    }

    const minted = createRequestLabels({
      secret: this.#secret,
      scope: this.#scope,
      tick,
      windowTicks: this.#windowTicks,
      lane: chosenLane,
      encoding: this.#encoding,
      domain: this.#domain,
    });

    if (markAccepted) {
      this.recordAccepted(chosenLane, tick);
    }

    return {
      ...minted,
      headers: {
        'x-rolling-tags': minted.tags.join(','),
        'x-rolling-tick': String(tick),
      },
    };
  }

  /**
   * Record that the server accepted a request on `lane` at `tick`.
   * @param {number} lane
   * @param {number} tick
   */
  recordAccepted(lane, tick) {
    validateLane(lane);
    validateTick(tick);
    if (lane >= this.#maxRequests) {
      throw new RangeError(`lane ${lane} exceeds maxRequests (${this.#maxRequests})`);
    }
    if (tick > this.#laneLastAccepted[lane]) {
      this.#laneLastAccepted[lane] = tick;
    }
  }
}
