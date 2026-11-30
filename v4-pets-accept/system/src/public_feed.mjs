import { closeSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { immutable } from './durable_store.mjs';

function checkRow(row) {
  if (!row || Object.keys(row).length !== 3 || !/^[0-9a-f]{64}$/.test(row.publicId) ||
      !Number.isSafeInteger(row.coarseWindowBucket) || row.coarseWindowBucket < 0 ||
      typeof row.payload !== 'string' || row.payload.length > 5464 ||
      Buffer.from(row.payload, 'base64').toString('base64') !== row.payload) {
    throw new Error('invalid public feed row');
  }
}

export class PublicFeed {
  #fd;
  #rows = new Map();
  #failed = false;

  // The relay holds the store's writer lease for this file and the decision WAL.
  constructor(path) {
    this.#fd = openSync(path, 'a+');
    try {
      const raw = readFileSync(path);
      const dry = raw.lastIndexOf(10) + 1;
      if (dry < raw.length) {
        const repair = openSync(path, 'r+');
        try {
          ftruncateSync(repair, dry);
          fsyncSync(repair);
        } finally { closeSync(repair); }
      }
      if (dry) for (const line of raw.subarray(0, dry - 1).toString('utf8').split('\n')) {
        const row = JSON.parse(line);
        checkRow(row);
        if (this.#rows.has(row.publicId)) throw new Error('duplicate durable public ID');
        this.#rows.set(row.publicId, row);
      }
      if (process.platform !== 'win32' && !raw.length) {
        const directory = openSync(dirname(path), 'r');
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  get size() { return this.#rows.size; }

  publish(item) {
    if (this.#failed || this.#fd === undefined) throw new Error('feed requires reopen');
    const row = { publicId: item.outboxId, coarseWindowBucket: item.publicMetadata.coarseWindowBucket,
      payload: item.rawMessageBytes };
    checkRow(row);
    const old = this.#rows.get(row.publicId);
    if (old) {
      if (old.payload !== row.payload || old.coarseWindowBucket !== row.coarseWindowBucket) {
        throw new Error('public ID is bound to a different row');
      }
      return false;
    }
    const bytes = Buffer.from(JSON.stringify(row) + '\n');
    try {
      let position = 0;
      while (position < bytes.length) {
        const count = writeSync(this.#fd, bytes, position, bytes.length - position);
        if (!count) throw new Error('zero-byte feed write');
        position += count;
      }
      fsyncSync(this.#fd);
      this.#rows.set(row.publicId, row);
      return true;
    } catch (error) {
      this.#failed = true;
      throw error;
    }
  }

  view() { return immutable([...this.#rows.values()]); }

  close() {
    if (this.#fd !== undefined) closeSync(this.#fd);
    this.#fd = undefined;
  }
}
