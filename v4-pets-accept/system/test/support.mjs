import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { Agent, request } from 'node:https';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { bn254 } from '@noble/curves/bn254.js';
import { circuit } from '../bench/fixtures.mjs';
import { clockId, messageFor, nonceFor, scope } from '../bench/trace.mjs';
import { ingressPacket } from '../src/relay_service.mjs';
import { messageHash, ORDER, sha, uint, wireLayout } from '../src/wire.mjs';

export const cache = fileURLToPath(new URL('../run-cache/', import.meta.url));
mkdirSync(cache, { recursive: true });

export function tlsMaterial(directory) {
  mkdirSync(directory, { recursive: true });
  const key = join(directory, 'localhost-key.pem');
  const cert = join(directory, 'localhost-cert.pem');
  const opensslConfig = join(directory, 'localhost.cnf');
  writeFileSync(opensslConfig, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n' +
    '[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyCertSign\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n');
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-days', '2', '-config', opensslConfig, '-keyout', key, '-out', cert],
  { encoding: 'utf8', windowsHide: true, cwd: directory });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

export function credentials() {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { key: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex'),
    token: randomBytes(32).toString('hex') };
}

export function relayConfig({ profile, directory, authorization, tls, roots, clock, ...rest }) {
  const artifact = circuit(profile);
  const privateKey = createPrivateKey({ key: Buffer.from(authorization.key, 'hex'), type: 'pkcs8', format: 'der' });
  return { ...rest, directory, clock, width: artifact.width, mode: artifact.mode, clockId, scope,
    initialRoot: BigInt(roots[0]), vkBytes: artifact.vkBytes, vkHash: artifact.vkHash,
    orderKeys: { privateKey, publicKey: createPublicKey(privateKey) }, development: true, tls,
    token: Buffer.from(authorization.token, 'hex') };
}

export class Client {
  #port;
  #token;
  #agent;
  constructor(port, token, cert, sockets = 8) {
    this.#port = port;
    this.#token = token;
    this.#agent = new Agent({ ca: cert, keepAlive: true, maxSockets: sockets, minVersion: 'TLSv1.3',
      rejectUnauthorized: true });
  }

  begin(length, { token = this.#token, type = 'application/octet-stream' } = {}) {
    const start = performance.now();
    let handshakeMs = 0;
    let authorized = false;
    let observed;
    let opened;
    const connected = new Promise(resolve => { opened = resolve; });
    const result = new Promise((resolve, reject) => { observed = { resolve, reject }; });
    const req = request({ host: '127.0.0.1', port: this.#port, method: 'POST', path: '/submit', agent: this.#agent,
      headers: { authorization: 'Bearer ' + token, 'content-type': type, 'content-length': length } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => observed.resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'),
        rttMs: performance.now() - start, handshakeMs, freshTls: !req.reusedSocket, authorized }));
      res.on('error', observed.reject);
    });
    req.once('socket', s => {
      if (!s.connecting && s.authorized) {
        authorized = true;
        opened();
      } else {
        const begun = performance.now();
        s.once('secureConnect', () => {
          handshakeMs = performance.now() - begun;
          authorized = s.authorized && s.getProtocol() === 'TLSv1.3';
          opened();
        });
      }
    });
    req.setTimeout(30000, () => req.destroy(new Error('client request timed out')));
    req.once('error', observed.reject);
    return { req, connected, result };
  }

  submit(bytes, options) {
    const { req, result } = this.begin(bytes.length, options);
    req.end(bytes);
    return result;
  }

  close() { this.#agent.destroy(); }
}

export function loadProofs(profile, plan, { test = false, partial = false, fromCache = false } = {}) {
  const prefix = profile + (test ? '-test' : '');
  const bodies = new Map();
  const batches = [];
  const frozen = new URL('../bench/proof-pools/' + prefix + '.json.gz', import.meta.url);
  if (!fromCache && existsSync(frozen)) {
    const bytes = readFileSync(frozen);
    const archive = JSON.parse(gunzipSync(bytes));
    assert.equal(archive.profile, prefix);
    assert.equal(archive.records.length, plan.proofs.length);
    archive.records.forEach(({ body, proofMs, backend }, index) => {
      const value = Buffer.from(body, 'hex');
      assert.equal(value.readUIntBE(104, 6), plan.proofs[index].tick);
      bodies.set(index, { body: value, proofMs, backend });
    });
    return { bodies, batches: [{ file: 'bench/proof-pools/' + prefix + '.json.gz', sha256: sha(bytes).toString('hex') }] };
  }
  for (const backend of ['pools', 'native-pools', 'retick-pools']) {
    const directory = join(cache, backend);
    if (!existsSync(directory)) continue;
    for (const file of readdirSync(directory).sort().filter(name => new RegExp('^' + prefix + '-\\d+-\\d+\\.ndjson$').test(name))) {
      const bytes = readFileSync(join(directory, file));
      const end = bytes.lastIndexOf(10);
      if (end < 0) continue;
      batches.push({ file: backend + '/' + file, sha256: sha(bytes.subarray(0, end + 1)).toString('hex') });
      for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
        const row = JSON.parse(line);
        const descriptor = plan.proofs[row.index];
        assert(descriptor && /^[0-9a-f]+$/.test(row.body));
        const body = Buffer.from(row.body, 'hex');
        assert.equal(body.readUIntBE(104, 6), descriptor.tick);
        // A completed native shard supersedes a JS duplicate if both were generated.
        bodies.set(row.index, { body, proofMs: row.proofMs, backend });
      }
    }
  }
  if (!partial) assert.equal(bodies.size, plan.proofs.length, profile + ' proof pool must be prepared first');
  return { bodies, batches };
}

export function offSubgroupPoint() {
  const { Fp2 } = bn254.fields;
  const G2 = bn254.G2.Point;
  function byOrder(point) {
    let sum = G2.ZERO;
    for (let n = ORDER; n; n >>= 1n) {
      if (n & 1n) sum = sum.add(point);
      point = point.double();
    }
    return sum;
  }
  assert(byOrder(G2.BASE).is0());
  for (let n = 1n; n < 100n; n++) {
    const x = { c0: n, c1: 0n };
    const rhs = Fp2.add(Fp2.mul(Fp2.sqr(x), x), G2.CURVE().b);
    let y;
    try { y = Fp2.sqrt(rhs); } catch { continue; }
    assert(Fp2.eql(Fp2.sqr(y), rhs));
    if (!byOrder(G2.fromAffine({ x, y })).is0()) return Buffer.concat([x.c0, x.c1, y.c0, y.c1].map(v => uint(v, 32)));
  }
  throw new Error('missing G2 negative control');
}

let outside;
export function material(event, plan, pool, policy, label = '') {
  const proof = plan.proofs[event.proof];
  const record = pool.bodies.get(event.proof);
  assert(record, 'missing real proof');
  let message = messageFor(proof);
  let nonce = nonceFor(proof);
  let unsigned = record.body;
  if (event.kind === 'badNonce') {
    message = Buffer.from('bad-nonce-never-publish:' + label);
    nonce = sha('bad-nonce', nonce, label);
  }
  if (event.kind === 'badPayload') message = Buffer.from('bad-payload-never-publish:' + label);
  if (['badG2', 'badProof', 'malformed'].includes(event.kind)) {
    const layout = wireLayout(policy.tags);
    unsigned = Buffer.from(unsigned);
    message = Buffer.from('private-rejected-' + event.kind + ':' + label);
    uint(messageHash(message, nonce), 32).copy(unsigned, layout.message);
    if (event.kind === 'badG2') {
      outside ??= offSubgroupPoint();
      outside.copy(unsigned, layout.proof + 64);
    }
    if (event.kind === 'malformed') unsigned[layout.version] ^= 1;
  }
  return { unsigned, nonce, message, bytes: ingressPacket(message, nonce, unsigned), proof };
}

export class ReferenceFifo {
  #live = new Map();
  constructor(width, mode = 'dyadic') {
    this.width = width;
    this.mode = mode;
  }

  apply(actor, lane, tick) {
    const previous = (this.#live.get(actor) ?? []).filter(event => this.mode === 'dyadic' ?
      event.tick > tick - this.width : Math.floor(event.tick / this.width) === Math.floor(tick / this.width));
    // Ordinary quota and the chosen anonymous lane both constrain an attempt.
    assert(previous.length <= 8);
    if (previous.length === 8 || previous.some(e => e.lane === lane)) return false;
    previous.push({ lane, tick });
    this.#live.set(actor, previous);
    return true;
  }
}

export function expectedCode(event, proof, oracle, tick) {
  if (['lawful', 'freshRetry', 'sameLane', 'crossBoundary'].includes(event.kind)) {
    return oracle.apply(proof.actor, proof.lane, tick) ? 'ACCEPTED' : 'RATE_CONFLICT';
  }
  return { duplicate: 'DUPLICATE_REQUEST', revoked: 'ROOT_NOT_LIVE', staleRetry: 'TICK_MISMATCH',
    badNonce: 'MESSAGE_BINDING', badPayload: 'MESSAGE_BINDING', badProof: 'INVALID_GROTH16',
    badG2: 'INVALID_G2_SUBGROUP', malformed: 'INVALID_VERSION' }[event.kind];
}

export function checkFeed(rows, expected, forbidden = []) {
  const payloads = [];
  const ids = new Set();
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['coarseWindowBucket', 'payload', 'publicId']);
    assert(/^[0-9a-f]{64}$/.test(row.publicId));
    assert(!ids.has(row.publicId));
    ids.add(row.publicId);
    assert(!forbidden.includes(row.publicId));
    payloads.push(row.coarseWindowBucket + ':' + row.payload);
  }
  assert.deepEqual(payloads.sort(), [...expected].sort());
}

export const feedKey = (message, tick, width) => Math.floor(tick / width) + ':' + message.toString('base64');

export async function childRelay(setup, configPath) {
  writeFileSync(configPath, JSON.stringify(setup));
  const task = fork(fileURLToPath(new URL('./relay_child.mjs', import.meta.url)), [configPath],
    { silent: true, windowsHide: true });
  let stdout = '';
  let stderr = '';
  task.stdout.on('data', text => { stdout += text; });
  task.stderr.on('data', text => { stderr += text; });
  const pending = new Map();
  let id = 0;
  let online;
  let failed;
  const ready = new Promise((resolve, reject) => { online = resolve; failed = reject; });
  const exit = new Promise(resolve => {
    task.once('exit', (code, signal) => {
      failed(new Error('relay child exited before ready: ' + stderr));
      for (const [_, request] of pending) request.reject(new Error('relay child exited: ' + stderr));
      resolve({ code, signal, stdout, stderr });
    });
  });
  task.on('error', failed);
  task.on('message', message => {
    if (message.ready) online(message);
    else {
      const wait = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) wait.reject(new Error(message.error));
      else wait.resolve(message.value);
    }
  });
  const start = await ready;
  const command = (type, args = {}) => new Promise((resolve, reject) => {
    const sequence = ++id;
    pending.set(sequence, { resolve, reject });
    task.send({ ...args, type, id: sequence }, error => {
      if (error) {
        pending.delete(sequence);
        reject(error);
      }
    });
  });
  return { ...start, command, exit, stop: async () => {
    await command('close');
    assert.equal((await exit).code, 0);
  } };
}
