import { closeSync, existsSync, fsyncSync, fstatSync, ftruncateSync, mkdirSync, openSync,
  readFileSync, readSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sha } from './wire.mjs';

const MAX_FRAME = 16 * 1024 * 1024;
const CHECKSUM_BYTES = 32;

export function immutable(value) {
  function freeze(copy) {
    if (copy && typeof copy === 'object') {
      for (const nested of Object.values(copy)) freeze(nested);
      Object.freeze(copy);
    }
    return copy;
  }
  return freeze(structuredClone(value));
}

function frame(record) {
  const payload = Buffer.from(JSON.stringify(record), 'utf8');
  if (!payload.length || payload.length > MAX_FRAME) throw new Error('record exceeds WAL frame limit');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([length, payload, sha(length, payload)]);
}

function readAt(fd, bytes, offset) {
  const data = Buffer.allocUnsafe(bytes);
  let done = 0;
  while (done < bytes) {
    const count = readSync(fd, data, done, bytes - done, offset + done);
    if (!count) throw new Error('WAL changed under the exclusive writer');
    done += count;
  }
  return data;
}

function at(fd, start, end) {
  if (end - start < 4) return null;
  const header = readAt(fd, 4, start);
  const length = header.readUInt32BE();
  if (!length || length > MAX_FRAME) throw new Error('invalid WAL frame length');
  const offset = start + 4 + length + CHECKSUM_BYTES;
  if (offset > end) return null;
  const bytes = readAt(fd, length + CHECKSUM_BYTES, start + 4);
  const payload = bytes.subarray(0, length);
  const digest = bytes.subarray(length);
  if (!digest.equals(sha(header, payload))) throw new Error('WAL checksum mismatch');
  return { start, offset, digest: digest.toString('hex'), value: JSON.parse(payload.toString('utf8')) };
}

function writeAll(fd, bytes) {
  let written = 0;
  while (written < bytes.length) {
    const next = writeSync(fd, bytes, written, bytes.length - written);
    if (!next) throw new Error('zero-byte write');
    written += next;
  }
}

function syncDirectory(directory) {
  // Node's Windows file API cannot open a directory for fsync.
  if (process.platform === 'win32') return;
  const fd = openSync(directory, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export class DurableStore {
  #fd;
  #lock;
  #directory;
  #config;
  #fault;
  #offset = 0;
  #anchor;
  #broken = false;
  #last = -1n;
  #tick = -1;
  #root;
  #grace = null;
  #buckets = new Map();
  #receipts = new Map();
  #accepted = new Map();
  #acceptedTotal = 0;
  #outbox = new Map();

  constructor(directory, configuration, { fault } = {}) {
    this.#directory = directory;
    this.#config = configuration;
    this.#root = configuration.initialRoot;
    this.#fault = fault;
    mkdirSync(directory, { recursive: true });
    this.#lock = new DatabaseSync(join(directory, 'writer-lock.sqlite'));
    try {
      this.#lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
      this.#fd = openSync(join(directory, 'events.wal'), 'a+');
      this.recovery = this.#recover();
      if (!this.#offset) {
        this.#append({ kind: 'init', config: configuration.id });
        syncDirectory(directory);
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  get lastSequence() { return this.#last; }
  get lastTick() { return this.#tick; }
  get currentRoot() { return this.#root; }

  #recover() {
    const end = fstatSync(this.#fd).size;
    const stats = { snapshot: false, replayed: 0, truncatedBytes: 0 };
    if (!end) return stats;
    const header = at(this.#fd, 0, end);
    if (!header || header.value.kind !== 'init' || header.value.config !== this.#config.id) {
      throw new Error('store configuration mismatch or incomplete initialization');
    }
    this.#offset = header.offset;
    this.#anchor = header;
    const path = join(this.#directory, 'snapshot.json');
    if (existsSync(path)) {
      let saved;
      try {
        const envelope = JSON.parse(readFileSync(path, 'utf8'));
        if (sha(envelope.body).toString('hex') === envelope.hash) saved = JSON.parse(envelope.body);
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
      }
      if (saved?.config === this.#config.id && Number.isSafeInteger(saved.anchor?.start) &&
          saved.anchor.start >= 0 && saved.anchor.offset <= end) {
        const actual = at(this.#fd, saved.anchor.start, end);
        if (actual?.offset === saved.anchor.offset && actual.digest === saved.anchor.digest) {
          this.#restore(saved.state);
          this.#offset = actual.offset;
          this.#anchor = actual;
          stats.snapshot = true;
        }
      }
    }
    while (this.#offset < end) {
      const next = at(this.#fd, this.#offset, end);
      if (!next) {
        stats.truncatedBytes = end - this.#offset;
        // Windows append handles cannot set EOF. The exclusive lease also covers this repair handle.
        const repair = openSync(join(this.#directory, 'events.wal'), 'r+');
        try {
          ftruncateSync(repair, this.#offset);
          fsyncSync(repair);
        } finally { closeSync(repair); }
        break;
      }
      this.#apply(next.value);
      this.#offset = next.offset;
      this.#anchor = next;
      stats.replayed++;
    }
    return stats;
  }

  #restore(state) {
    this.#last = BigInt(state.last);
    this.#tick = state.tick;
    this.#root = state.root;
    this.#grace = state.grace;
    this.#buckets = new Map(state.buckets.map(([block, keys]) => [block, new Map(keys)]));
    this.#receipts = new Map(state.receipts);
    this.#accepted = new Map(state.accepted);
    this.#acceptedTotal = state.acceptedTotal;
    this.#outbox = new Map(state.outbox);
  }

  #apply(entry) {
    if (entry.kind === 'outbox_acked') {
      if (!this.#outbox.delete(entry.outboxId)) throw new Error('ack without pending outbox item');
      return;
    }
    if (!['packet', 'rotate'].includes(entry.kind) || BigInt(entry.seq) !== this.#last + 1n ||
        !Number.isInteger(entry.tick) || entry.tick < this.#tick) throw new Error('noncanonical WAL order');
    this.#last = BigInt(entry.seq);
    this.#tick = entry.tick;
    const block = Math.floor(entry.tick / this.#config.width);
    for (const old of this.#buckets.keys()) if (old < block - 1) this.#buckets.delete(old);
    const cutoff = entry.tick - this.#config.width;
    for (const [id, tick] of this.#accepted) {
      if (tick > cutoff) break;
      this.#accepted.delete(id);
    }
    for (const [seq, receipt] of this.#receipts) {
      if (receipt.tick > cutoff) break;
      this.#receipts.delete(seq);
    }
    if (this.#grace && this.#grace.through < entry.tick) this.#grace = null;
    if (entry.kind === 'rotate') {
      this.#grace = entry.graceThrough === null ? null : { root: this.#root, through: entry.graceThrough };
      this.#root = entry.root;
    } else if (entry.accepted) {
      if (entry.tags.length) {
        if (!this.#buckets.has(block)) this.#buckets.set(block, new Map());
        const keys = this.#buckets.get(block);
        for (const key of entry.tags) keys.set(key, entry.tick);
      }
      this.#accepted.set(entry.id, entry.tick);
      this.#acceptedTotal++;
      if (entry.outbox) {
        if (this.#outbox.has(entry.outbox.outboxId)) throw new Error('duplicate pending outbox ID');
        this.#outbox.set(entry.outbox.outboxId, entry.outbox);
      }
    }
    this.#receipts.set(entry.seq, { tick: entry.tick, digest: entry.digest, accepted: entry.accepted,
      code: entry.code, id: entry.id });
  }

  #append(entry) {
    if (this.#fd === undefined || this.#broken) throw new Error('store requires reopen');
    const bytes = frame(entry);
    try {
      if (this.#fault && entry.kind !== 'init') {
        const cut = Math.min(12, bytes.length);
        writeAll(this.#fd, bytes.subarray(0, cut));
        this.#fault('partial', entry);
        writeAll(this.#fd, bytes.subarray(cut));
      } else writeAll(this.#fd, bytes);
      fsyncSync(this.#fd);
      if (entry.kind !== 'init') this.#fault?.('synced', entry);
      const start = this.#offset;
      this.#offset += bytes.length;
      this.#anchor = { start, offset: this.#offset, digest: bytes.subarray(-CHECKSUM_BYTES).toString('hex') };
      if (entry.kind !== 'init') this.#apply(entry);
    } catch (error) {
      this.#broken = true;
      throw error;
    }
  }

  receipt(sequence) {
    const receipt = this.#receipts.get(String(sequence));
    return receipt && immutable(receipt);
  }
  containsRequest(id) { return this.#accepted.has(id); }
  pending() { return immutable([...this.#outbox.values()]); }
  acknowledge(outboxId) {
    if (!this.#outbox.has(outboxId)) throw new Error('unknown pending outbox ID');
    this.#append({ kind: 'outbox_acked', outboxId });
  }
  isRootAllowed(root, tick) {
    return root === this.#root || (root === this.#grace?.root && tick <= this.#grace.through);
  }
  mayRotate(tick, immediate) { return immediate || !this.#grace || tick > this.#grace.through; }

  hasConflict(tags, tick) {
    const block = Math.floor(tick / this.#config.width);
    for (const candidate of [block - 1, block]) {
      const keys = this.#buckets.get(candidate);
      if (keys && tags.some(tag => (keys.get(tag) ?? -Infinity) > tick - this.#config.width)) return true;
    }
    return false;
  }

  commit(entry) {
    if (BigInt(entry.seq) !== this.#last + 1n || entry.tick < this.#tick) throw new Error('invalid commit order');
    this.#append(entry);
  }

  inspect() {
    const liveTags = [...this.#buckets.values()].reduce((n, keys) =>
      n + [...keys.values()].filter(tick => tick > this.#tick - this.#config.width).length, 0);
    return immutable({ tick: this.#tick, sequence: String(this.#last), root: this.#root, grace: this.#grace,
      retainedBuckets: this.#buckets.size, tags: [...this.#buckets.values()].reduce((n, tags) => n + tags.size, 0),
      liveTags, receipts: this.#receipts.size, acceptedIds: this.#accepted.size,
      accepted: this.#acceptedTotal, pendingOutbox: this.#outbox.size, walBytes: this.#offset });
  }

  snapshot() {
    if (this.#fd === undefined || this.#broken || !this.#anchor) throw new Error('store requires reopen');
    this.#fault?.('checkpoint');
    const { start, offset, digest } = this.#anchor;
    const body = JSON.stringify({ config: this.#config.id, anchor: { start, offset, digest },
      state: { last: String(this.#last), tick: this.#tick, root: this.#root, grace: this.#grace,
        buckets: [...this.#buckets].map(([block, tags]) => [block, [...tags]]),
        receipts: [...this.#receipts], accepted: [...this.#accepted], acceptedTotal: this.#acceptedTotal,
        outbox: [...this.#outbox] } });
    const temp = join(this.#directory, 'snapshot.next');
    const fd = openSync(temp, 'w');
    try {
      writeAll(fd, Buffer.from(JSON.stringify({ body, hash: sha(body).toString('hex') })));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temp, join(this.#directory, 'snapshot.json'));
    syncDirectory(this.#directory);
  }

  close() {
    try {
      if (this.#fd !== undefined) closeSync(this.#fd);
    } finally {
      this.#fd = undefined;
      if (this.#lock) this.#lock.close();
      this.#lock = undefined;
    }
  }
}
