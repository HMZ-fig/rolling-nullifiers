import { randomBytes, verify } from 'node:crypto';
import { groth16 } from 'snarkjs';
import { DurableStore, immutable } from './durable_store.mjs';
import { AdmissionError, MAX_TICK, ORDER, authenticatedTicket, decodeProof, decodeStatement,
  messageHash, policyFor, requireValue, rotationMessage, sha, uint, wireLayout } from './wire.mjs';

const negative = code => ({ accepted: false, code, committed: false, replay: false });
export const MAX_PAYLOAD = 4096;

export class DirectDyadicVerifier {
  #policy;
  #layout;
  #rootStore;
  #publicKey;
  #scope;
  #vk;
  #vkHash;
  #configId;
  #tail = Promise.resolve();
  #closing = false;
  #snapshotEvery;
  #verifications = 0;

  constructor({ directory, width, clockId, scope, vkBytes, vkHash, initialRoot, publicKey,
    mode = 'dyadic', development = false, snapshotEvery = 256, fault }) {
    this.#policy = policyFor(mode, width, clockId);
    this.#layout = wireLayout(this.#policy.tags);
    requireValue(Buffer.isBuffer(vkHash) && Buffer.isBuffer(vkBytes) && sha(vkBytes).equals(vkHash), 'VK_HASH_MISMATCH');
    requireValue(Buffer.isBuffer(scope) && scope.length === 32, 'INVALID_SCOPE');
    requireValue(typeof initialRoot === 'bigint' && initialRoot >= 0n && initialRoot < ORDER, 'INVALID_ROOT');
    requireValue(publicKey?.type === 'public' && publicKey.asymmetricKeyType === 'ed25519', 'INVALID_ORDER_KEY');
    requireValue(Number.isSafeInteger(snapshotEvery) && snapshotEvery >= 0, 'INVALID_SNAPSHOT_INTERVAL');
    this.#vk = JSON.parse(vkBytes.toString('utf8'));
    const arity = this.#policy.tags + 4;
    requireValue(this.#vk.protocol === 'groth16' && this.#vk.curve === 'bn128' && this.#vk.nPublic === arity &&
      Array.isArray(this.#vk.IC) && this.#vk.IC.length === arity + 1, 'INVALID_VK_ARITY');
    requireValue(development || JSON.stringify(this.#vk.vk_delta_2) !== JSON.stringify(this.#vk.vk_gamma_2),
      'UNCONTRIBUTED_DEVELOPMENT_VK');
    this.#vkHash = Buffer.from(vkHash);
    this.#scope = Buffer.from(scope);
    this.#publicKey = publicKey;
    this.#snapshotEvery = snapshotEvery;
    this.#configId = sha('RN4/store\0', this.#policy.policyId, this.#vkHash, this.#scope,
      uint(initialRoot, 32), publicKey.export({ type: 'spki', format: 'der' }));
    this.#rootStore = new DurableStore(directory, { id: this.#configId.toString('hex'), width,
      initialRoot: String(initialRoot) }, { fault });
  }

  get packetBytes() { return this.#layout.bytes; }
  get configurationId() { return Buffer.from(this.#configId); }
  get verificationCalls() { return this.#verifications; }
  get recovery() { return immutable(this.#rootStore.recovery); }
  get lastTick() { return this.#rootStore.lastTick; }
  get nextSequence() { return this.#rootStore.lastSequence + 1n; }
  inspect() { return immutable(this.#rootStore.inspect()); }
  pendingOutbox() { return this.#rootStore.pending(); }
  acknowledge(outboxId) { return this.#enqueue(() => this.#rootStore.acknowledge(outboxId)); }

  #enqueue(work) {
    if (this.#closing) return Promise.reject(new Error('verifier closed'));
    const result = this.#tail.then(work);
    this.#tail = result.catch(() => {});
    return result;
  }

  #prior(ticket) {
    const existing = this.#rootStore.receipt(ticket.sequence);
    if (existing?.digest === ticket.digest) {
      return { accepted: existing.accepted, code: existing.code, ...(existing.id ? { id: existing.id } : {}),
        replay: true, committed: false };
    }
    requireValue(ticket.sequence === this.#rootStore.lastSequence + 1n && ticket.tick >= this.#rootStore.lastTick,
      'INVALID_ORDER_SEQUENCE');
    return null;
  }

  submit(bytes, application = {}, timings = {}) {
    if (!Buffer.isBuffer(bytes) || bytes.length !== this.#layout.bytes) return Promise.resolve(negative('INVALID_LENGTH'));
    const admitted = Buffer.from(bytes);
    const payload = Buffer.isBuffer(application.message) && application.message.length <= MAX_PAYLOAD ?
      Buffer.from(application.message) : null;
    const nonce = Buffer.isBuffer(application.nonce) && application.nonce.length === 32 ?
      Buffer.from(application.nonce) : null;
    return this.#enqueue(async () => {
      let ticket;
      try {
        ticket = authenticatedTicket(admitted, this.#layout, this.#publicKey);
        const replay = this.#prior(ticket);
        if (replay) return replay;
      } catch (error) {
        if (error instanceof AdmissionError) return negative(error.code);
        throw error;
      }
      const entry = { kind: 'packet', seq: String(ticket.sequence), tick: ticket.tick, digest: ticket.digest,
        accepted: false };
      try {
        const request = decodeStatement(admitted, this.#policy, this.#layout, this.#vkHash, this.#scope);
        requireValue(this.#rootStore.isRootAllowed(String(request.root), request.tick), 'ROOT_NOT_LIVE');
        requireValue(!this.#rootStore.containsRequest(request.id), 'DUPLICATE_REQUEST');
        requireValue(payload && nonce && messageHash(payload, nonce) === request.msgHash, 'MESSAGE_BINDING');
        const decoding = performance.now();
        const proof = decodeProof(admitted, this.#layout.proof);
        timings.subgroupMs = performance.now() - decoding;
        const proofStart = performance.now();
        this.#verifications++;
        const verified = await groth16.verify(this.#vk, request.signals, proof);
        timings.groth16Ms = performance.now() - proofStart;
        requireValue(verified, 'INVALID_GROTH16');
        const tags = request.tags.map(value => value.toString(16));
        requireValue(!this.#rootStore.hasConflict(tags, request.tick), 'RATE_CONFLICT');
        const outbox = { outboxId: randomBytes(32).toString('hex'), rawMessageBytes: payload.toString('base64'),
          publicMetadata: { coarseWindowBucket: Math.floor(request.tick / this.#policy.width) }, published: false };
        Object.assign(entry, { accepted: true, code: 'ACCEPTED', tags, id: request.id, outbox });
      } catch (error) {
        if (!(error instanceof AdmissionError)) throw error;
        entry.code = error.code;
      }
      return this.#commit(entry, timings);
    });
  }

  rotate({ tick, sequence, root, graceThrough, signature }) {
    const sig = Buffer.isBuffer(signature) ? Buffer.from(signature) : null;
    return this.#enqueue(() => {
      try {
        requireValue(Number.isInteger(tick) && tick >= 0 && tick <= MAX_TICK && typeof sequence === 'bigint' &&
          sequence >= 0n && sequence < 1n << 64n && typeof root === 'bigint' && root >= 0n && root < ORDER &&
          (graceThrough === null || (Number.isInteger(graceThrough) && graceThrough >= tick &&
          graceThrough <= Math.min(MAX_TICK, tick + this.#policy.width - 1))) && sig?.length === 64, 'INVALID_ROTATION');
        const message = rotationMessage(sequence, tick, root, graceThrough, this.#configId);
        requireValue(verify(null, message, this.#publicKey, sig), 'INVALID_ORDER_AUTH');
        const digest = sha(message, sig).toString('hex');
        const replay = this.#prior({ tick, sequence, digest });
        if (replay) return replay;
        requireValue(this.#rootStore.mayRotate(tick, graceThrough === null) &&
          String(root) !== this.#rootStore.currentRoot, 'INVALID_ROTATION');
        return this.#commit({ kind: 'rotate', seq: String(sequence), tick, root: String(root), graceThrough,
          digest, accepted: true, code: 'ROTATED' });
      } catch (error) {
        if (error instanceof AdmissionError) return negative(error.code);
        throw error;
      }
    });
  }

  #commit(entry, timings = {}) {
    const start = performance.now();
    this.#rootStore.commit(entry);
    timings.walMs = performance.now() - start;
    let checkpoint = 'NONE';
    if (this.#snapshotEvery && (BigInt(entry.seq) + 1n) % BigInt(this.#snapshotEvery) === 0n) {
      const began = performance.now();
      try {
        this.#rootStore.snapshot();
        checkpoint = 'SAVED';
      } catch {
        checkpoint = 'COMMITTED_CHECKPOINT_DEFERRED';
      } finally {
        timings.checkpointMs = performance.now() - began;
      }
    }
    return { accepted: entry.accepted, code: entry.code, ...(entry.id ? { id: entry.id } : {}),
      replay: false, committed: true, checkpoint };
  }

  snapshot() { return this.#enqueue(() => this.#rootStore.snapshot()); }

  async close() {
    this.#closing = true;
    await this.#tail;
    this.#rootStore.close();
  }
}
