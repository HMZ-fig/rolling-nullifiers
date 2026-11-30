import { createHash, sign, verify } from 'node:crypto';
import { bn254, bn254_Fr } from '@noble/curves/bn254.js';

const { Fp, Fp2 } = bn254.fields;
const G1 = bn254.G1.Point;
const G2 = bn254.G2.Point;
export const ORDER = bn254_Fr.ORDER;
export const MAX_TICK = 2 ** 48 - 1;
const SPACE = 1n << 512n;
const CEILING = SPACE - SPACE % ORDER;
const MAGIC = Buffer.from('RND3');
export const sha = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest();
};

export class AdmissionError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function requireValue(condition, code) {
  if (!condition) throw new AdmissionError(code);
}

export function uint(value, bytes) {
  const hex = BigInt(value).toString(16);
  if (hex.startsWith('-') || hex.length > 2 * bytes) throw new RangeError('integer out of range');
  return Buffer.from(hex.padStart(2 * bytes, '0'), 'hex');
}

const asBigInt = bytes => BigInt('0x' + bytes.toString('hex'));

export function scalarHash(domain, ...parts) {
  for (let counter = 0; counter <= 0xffffffff; counter++) {
    const hash = createHash('sha512').update(domain);
    for (const part of parts) hash.update(part);
    const sample = asBigInt(hash.update(uint(counter, 4)).digest());
    if (sample < CEILING) return sample % ORDER;
  }
  throw new Error('hash-to-field exhausted');
}

export function messageHash(message, nonce) {
  requireValue(Buffer.isBuffer(message) && message.length <= 0xffffffff, 'INVALID_MESSAGE');
  requireValue(Buffer.isBuffer(nonce) && nonce.length === 32, 'INVALID_NONCE');
  return scalarHash('RN3/message\0', nonce, uint(message.length, 4), message);
}

export const scopeField = (policyId, scope) => scalarHash('RN3/scope-field\0', policyId, scope);

export function policyFor(mode, width, clockId, quota = 8) {
  requireValue(['dyadic', 'aligned', 'explicit'].includes(mode), 'INVALID_POLICY');
  requireValue(Number.isInteger(width) && width >= 2 && width <= 65536 && Number.isInteger(Math.log2(width)), 'INVALID_POLICY');
  requireValue(quota === 8 && Buffer.isBuffer(clockId) && clockId.length === 32, 'INVALID_POLICY');
  const tags = mode === 'dyadic' ? 1 + Math.log2(width) : mode === 'aligned' ? 1 : width;
  requireValue(tags + 4 <= 0xffff, 'INVALID_POLICY');
  const code = ['dyadic', 'aligned', 'explicit'].indexOf(mode);
  const policyId = sha('RN3/policy\0', uint(code, 1), uint(width, 4), uint(quota, 4), clockId);
  return { mode, width, quota, tags, policyId };
}

export function wireLayout(tags) {
  const proof = 174 + 32 * tags;
  return { version: 4, arity: 6, policy: 8, vk: 40, root: 72, tick: 104, scope: 110,
    message: 142, tags: 174, proof, sequence: proof + 256, signature: proof + 264,
    bytes: proof + 328 };
}

export function encodeBody({ policyId, vkHash, root, tick, scope, msgHash, tags, proof }) {
  const point = [...proof.pi_a.slice(0, 2), ...proof.pi_b.slice(0, 2).flat(), ...proof.pi_c.slice(0, 2)];
  const body = Buffer.concat([MAGIC, uint(3, 2), uint(tags.length + 4, 2), policyId, vkHash,
    uint(root, 32), uint(tick, 6), scope, uint(msgHash, 32), ...tags.map(tag => uint(tag, 32)),
    ...point.map(limb => uint(limb, 32))]);
  requireValue(body.length === wireLayout(tags.length).sequence, 'INVALID_LENGTH');
  return body;
}

export const ticketMessage = (body, sequence) =>
  Buffer.concat([Buffer.from('RN3/order\0'), uint(sequence, 8), sha(body)]);

export function signedPacket(body, sequence, privateKey) {
  return Buffer.concat([body, uint(sequence, 8), sign(null, ticketMessage(body, sequence), privateKey)]);
}

export function authenticatedTicket(packet, layout, publicKey) {
  requireValue(Buffer.isBuffer(packet) && packet.length === layout.bytes, 'INVALID_LENGTH');
  const sequence = packet.readBigUInt64BE(layout.sequence);
  requireValue(verify(null, ticketMessage(packet.subarray(0, layout.sequence), sequence), publicKey,
    packet.subarray(layout.signature)), 'INVALID_ORDER_AUTH');
  return { sequence, tick: packet.readUIntBE(layout.tick, 6), digest: sha(packet).toString('hex') };
}

export function decodeProof(bytes, offset) {
  const coord = at => {
    const limb = asBigInt(bytes.subarray(at, at + 32));
    requireValue(limb < Fp.ORDER, 'NONCANONICAL_COORDINATE');
    return limb;
  };
  function g1(at) {
    const x = coord(at);
    const y = coord(at + 32);
    requireValue(x !== 0n || y !== 0n, 'IDENTITY_PROOF_POINT');
    requireValue(Fp.eql(Fp.sqr(y), Fp.add(Fp.mul(Fp.sqr(x), x), 3n)), 'INVALID_G1_CURVE');
    try { G1.fromAffine({ x, y }).assertValidity(); }
    catch { throw new AdmissionError('INVALID_G1_SUBGROUP'); }
    return [String(x), String(y), '1'];
  }
  const a = g1(offset);
  const x = { c0: coord(offset + 64), c1: coord(offset + 96) };
  const y = { c0: coord(offset + 128), c1: coord(offset + 160) };
  requireValue(!(Fp2.is0(x) && Fp2.is0(y)), 'IDENTITY_PROOF_POINT');
  requireValue(Fp2.eql(Fp2.sqr(y), Fp2.add(Fp2.mul(Fp2.sqr(x), x), G2.CURVE().b)), 'INVALID_G2_CURVE');
  try { G2.fromAffine({ x, y }).assertValidity(); }
  catch { throw new AdmissionError('INVALID_G2_SUBGROUP'); }
  const c = g1(offset + 192);
  return { protocol: 'groth16', curve: 'bn128', pi_a: a, pi_c: c,
    pi_b: [[String(x.c0), String(x.c1)], [String(y.c0), String(y.c1)], ['1', '0']] };
}

export function decodeStatement(packet, policy, layout, vkHash, scope) {
  requireValue(packet.subarray(0, 4).equals(MAGIC) && packet.readUInt16BE(layout.version) === 3, 'INVALID_VERSION');
  requireValue(packet.readUInt16BE(layout.arity) === policy.tags + 4, 'INVALID_PUBLIC_ARITY');
  requireValue(packet.subarray(layout.policy, layout.vk).equals(policy.policyId), 'POLICY_MISMATCH');
  requireValue(packet.subarray(layout.vk, layout.root).equals(vkHash), 'VK_HASH_MISMATCH');
  requireValue(packet.subarray(layout.scope, layout.message).equals(scope), 'SCOPE_MISMATCH');
  const scalar = at => {
    const value = asBigInt(packet.subarray(at, at + 32));
    requireValue(value < ORDER, 'NONCANONICAL_SCALAR');
    return value;
  };
  const root = scalar(layout.root);
  const msg = scalar(layout.message);
  const tick = packet.readUIntBE(layout.tick, 6);
  const tags = Array.from({ length: policy.tags }, (_, i) => scalar(layout.tags + i * 32));
  const id = sha('RN3/request\0', packet.subarray(0, layout.proof)).toString('hex');
  return { root, tick, tags, id, msgHash: msg,
    signals: [...tags, root, BigInt(tick), scopeField(policy.policyId, scope), msg].map(String) };
}

export function rotationMessage(sequence, tick, root, graceThrough, configurationId) {
  return Buffer.concat([Buffer.from('RN4/rotate\0'), configurationId, uint(sequence, 8),
    uint(tick, 6), uint(root, 32), uint(Number(graceThrough !== null), 1), uint(graceThrough ?? 0, 6)]);
}
