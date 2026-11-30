import { createServer } from 'node:https';
import { sign, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { immutable } from './durable_store.mjs';
import { DirectDyadicVerifier, MAX_PAYLOAD } from './direct_dyadic_verifier.mjs';
import { PublicFeed } from './public_feed.mjs';
import { AdmissionError, MAX_TICK, decodeStatement, messageHash, policyFor, requireValue,
  rotationMessage, signedPacket, uint, wireLayout } from './wire.mjs';

export function ingressPacket(message, nonce, unsignedBody) {
  if (!Buffer.isBuffer(message) || message.length > MAX_PAYLOAD || !Buffer.isBuffer(nonce) ||
      nonce.length !== 32 || !Buffer.isBuffer(unsignedBody)) throw new Error('invalid ingress packet');
  return Buffer.concat([uint(message.length, 4), message, nonce, unsignedBody]);
}

function unpack(bytes, unsignedBytes) {
  requireValue(bytes.length >= 36 + unsignedBytes, 'INVALID_LENGTH');
  const count = bytes.readUInt32BE();
  requireValue(count <= MAX_PAYLOAD && bytes.length === 36 + count + unsignedBytes, 'INVALID_LENGTH');
  return { message: bytes.subarray(4, 4 + count), nonce: bytes.subarray(4 + count, 36 + count),
    unsigned: bytes.subarray(36 + count) };
}

function readRequest(request, length) {
  return new Promise((resolve, reject) => {
    const bytes = Buffer.alloc(length);
    let offset = 0;
    request.on('data', chunk => {
      if (offset + chunk.length > length) {
        reject(new AdmissionError('INVALID_LENGTH'));
        request.destroy();
      } else {
        chunk.copy(bytes, offset);
        offset += chunk.length;
      }
    });
    request.once('end', () => offset === length ? resolve(bytes) : reject(new AdmissionError('INVALID_LENGTH')));
    request.once('aborted', () => reject(new AdmissionError('INVALID_LENGTH')));
    request.once('error', reject);
    request.setTimeout(5000, () => request.destroy(new AdmissionError('READ_TIMEOUT')));
  });
}

export function wallClock({ epochMs, tickMs, now = Date.now }) {
  if (!Number.isSafeInteger(epochMs) || !Number.isSafeInteger(tickMs) || tickMs <= 0) throw new Error('invalid clock');
  return () => Math.floor((now() - epochMs) / tickMs);
}

export class RelayService {
  #verifier;
  #feed;
  #server;
  #privateKey;
  #clock;
  #policy;
  #scope;
  #vkHash;
  #layout;
  #authorization;
  #limit;
  #count = 0;
  #tail = Promise.resolve();
  #failed = false;
  #audit;
  #fault;
  #intake = { maximumAdmitted: 0, backpressure: 0, everySignature: 0, checkpointDeferred: 0 };
  #startup;
  #closed = false;

  constructor({ directory, tls, token, clock, orderKeys, maxAdmitted = 8, audit, fault, ...config }) {
    if (typeof clock !== 'function' || !Buffer.isBuffer(token) || token.length !== 32 ||
        !orderKeys?.privateKey || !Number.isSafeInteger(maxAdmitted) || maxAdmitted < 1 || maxAdmitted > 1024 ||
        !tls?.key || !tls?.cert) throw new Error('invalid relay configuration');
    this.#privateKey = orderKeys.privateKey;
    this.#clock = clock;
    this.#policy = policyFor(config.mode ?? 'dyadic', config.width, config.clockId);
    this.#scope = Buffer.from(config.scope);
    this.#vkHash = Buffer.from(config.vkHash);
    this.#layout = wireLayout(this.#policy.tags);
    this.#authorization = Buffer.from('Bearer ' + token.toString('hex'));
    this.#limit = maxAdmitted;
    this.#audit = audit;
    this.#fault = fault;
    const start = performance.now();
    this.#verifier = new DirectDyadicVerifier({ directory, publicKey: orderKeys.publicKey, fault, ...config });
    try {
      this.#feed = new PublicFeed(join(directory, 'public_feed.ndjson'));
      this.#startup = { ...this.#verifier.recovery, pending: this.#verifier.pendingOutbox().length,
        reopenMs: performance.now() - start, pushed: 0, deduplicated: 0, drainMs: 0 };
      this.#server = createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.3', headersTimeout: 5000,
        requestTimeout: 6000, maxHeaderSize: 4096 }, (req, res) => { void this.#handle(req, res); });
    } catch (error) {
      this.#feed?.close();
      void this.#verifier.close();
      throw error;
    }
  }

  async start() {
    const start = performance.now();
    const result = await this.#drain();
    Object.assign(this.#startup, result, { drainMs: performance.now() - start });
    await new Promise((resolve, reject) => {
      const failed = error => reject(error);
      this.#server.once('error', failed);
      this.#server.listen(0, '127.0.0.1', () => {
        this.#server.removeListener('error', failed);
        resolve();
      });
    });
    return this.#server.address().port;
  }

  #queue(op) {
    const next = this.#tail.then(op);
    this.#tail = next.catch(() => {});
    return next;
  }

  #tick() {
    const tick = this.#clock();
    requireValue(Number.isSafeInteger(tick) && tick >= 0 && tick <= MAX_TICK && tick >= this.#verifier.lastTick,
      'CLOCK_UNAVAILABLE');
    return tick;
  }

  async #drain() {
    const result = { pushed: 0, deduplicated: 0 };
    for (const item of this.#verifier.pendingOutbox()) {
      if (this.#feed.publish(item)) result.pushed++;
      else result.deduplicated++;
      this.#fault?.('afterFeedSync', item);
      await this.#verifier.acknowledge(item.outboxId);
    }
    return result;
  }

  async rotate(root, { immediateRevoke = true, graceEndTick } = {}) {
    return this.#queue(async () => {
      const tick = this.#tick();
      if (!immediateRevoke && !Number.isInteger(graceEndTick)) throw new Error('missing grace end tick');
      const graceThrough = immediateRevoke || graceEndTick === tick - 1 ? null : graceEndTick;
      const sequence = this.#verifier.nextSequence;
      const signature = sign(null, rotationMessage(sequence, tick, root, graceThrough, this.#verifier.configurationId),
        this.#privateKey);
      return this.#verifier.rotate({ tick, sequence, root, graceThrough, signature });
    });
  }

  async #admit(body, timing) {
    if (this.#failed) return { accepted: false, committed: false, code: 'SERVICE_UNAVAILABLE' };
    const check = performance.now();
    let payload;
    let statement;
    let tick;
    try {
      payload = unpack(body, this.#layout.sequence);
      statement = decodeStatement(payload.unsigned, this.#policy, this.#layout, this.#vkHash, this.#scope);
      // A false binding never reaches the clock, signer or proof verifier.
      requireValue(messageHash(payload.message, payload.nonce) === statement.msgHash, 'MESSAGE_BINDING');
      tick = this.#tick();
      requireValue(tick === statement.tick, 'TICK_MISMATCH');
    } catch (error) {
      timing.bindingMs = performance.now() - check;
      if (error instanceof AdmissionError) return { accepted: false, committed: false, code: error.code };
      throw error;
    }
    timing.bindingMs = performance.now() - check;
    const issue = performance.now();
    const signed = signedPacket(payload.unsigned, this.#verifier.nextSequence, this.#privateKey);
    this.#intake.everySignature++;
    timing.signingMs = performance.now() - issue;
    const decision = await this.#verifier.submit(signed, payload, timing);
    if (decision.checkpoint === 'COMMITTED_CHECKPOINT_DEFERRED') this.#intake.checkpointDeferred++;
    if (decision.accepted && decision.committed) {
      const publish = performance.now();
      try { await this.#drain(); }
      catch {
        this.#failed = true;
        return { ...decision, publication: 'PENDING_REOPEN' };
      } finally { timing.outboxMs = performance.now() - publish; }
    }
    return decision;
  }

  async #handle(req, res) {
    const entered = performance.now();
    const timing = {};
    const finish = (status, text, code, outcome = {}) => {
      if (!res.destroyed) {
        res.writeHead(status, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(text),
          'cache-control': 'no-store', ...(status >= 500 || !req.complete ? { connection: 'close' } : {}) });
        res.end(text);
      }
      this.#audit?.(immutable({ ...outcome, code, status, timings: { ...timing, serverMs: performance.now() - entered } }));
    };
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (req.method !== 'POST' || req.url !== '/submit' || auth.length !== this.#authorization.length ||
        !timingSafeEqual(auth, this.#authorization)) {
      return finish(401, 'not admitted\n', 'UNAUTHENTICATED');
    }
    if (this.#failed || this.#closed || this.#count >= this.#limit) {
      this.#intake.backpressure++;
      return finish(503, 'unavailable\n', this.#failed ? 'SERVICE_UNAVAILABLE' : 'BACKPRESSURE');
    }
    const length = Number(req.headers['content-length']);
    if (req.headers['transfer-encoding'] || req.headers['content-type'] !== 'application/octet-stream' ||
        !Number.isSafeInteger(length) || length < 36 + this.#layout.sequence ||
        length > 36 + this.#layout.sequence + MAX_PAYLOAD) {
      return finish(400, 'not accepted\n', 'INVALID_LENGTH');
    }
    this.#count++;
    this.#intake.maximumAdmitted = Math.max(this.#intake.maximumAdmitted, this.#count);
    try {
      const body = await readRequest(req, length);
      const queued = performance.now();
      timing.ingressMs = queued - entered;
      const decision = await this.#queue(() => {
        timing.queueMs = performance.now() - queued;
        return this.#admit(body, timing);
      });
      const temporary = ['SERVICE_UNAVAILABLE', 'CLOCK_UNAVAILABLE'].includes(decision.code);
      const http = decision.accepted ? 202 : temporary ? 503 : 400;
      finish(http, decision.accepted ? 'accepted\n' : temporary ? 'unavailable\n' : 'not accepted\n',
        decision.code, decision);
    } catch (error) {
      if (error instanceof AdmissionError) finish(400, 'not accepted\n', error.code);
      else {
        this.#failed = true;
        finish(503, 'unavailable\n', 'SERVICE_UNAVAILABLE');
      }
    } finally { this.#count--; }
  }

  inspect() {
    return immutable({ state: this.#verifier.inspect(), ingress: this.#intake,
      groth16Calls: this.#verifier.verificationCalls, feedRecords: this.#feed.size, startup: this.#startup });
  }

  publicView() { return this.#feed.view(); }

  async close() {
    this.#closed = true;
    await new Promise(resolve => this.#server.close(() => resolve()));
    await this.#tail;
    this.#feed.close();
    await this.#verifier.close();
  }
}
