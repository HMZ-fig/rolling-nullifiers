import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildPoseidon } from 'circomlibjs';
import { encodeBody, messageHash, policyFor, scopeField, sha } from '../src/wire.mjs';
import { clockId, messageFor, nonceFor, scope } from './trace.mjs';

const v2 = new URL('../../../v2-pets-upgrade/bench/', import.meta.url);
const build = new URL('build/', v2);
const dense = JSON.parse(readFileSync(new URL('registry-depth20.json', v2)));
const LAST = BigInt(dense.leafIndex);

export function circuit(profile) {
  const [mode, widthText] = profile.split('-');
  const width = Number(widthText);
  const matches = readdirSync(build).filter(name => name.startsWith(profile + '-0-') && name.endsWith('.vk.json'));
  assert.equal(matches.length, 1);
  const name = matches[0].slice(0, -8);
  const vkPath = fileURLToPath(new URL(matches[0], build));
  const vkBytes = readFileSync(vkPath);
  const wasm = fileURLToPath(new URL(name + '_js/' + name + '.wasm', build));
  const zkey = fileURLToPath(new URL(name + '.zkey', build));
  assert(existsSync(wasm) && existsSync(zkey));
  return { mode, width, vkPath, vkBytes, vkHash: sha(vkBytes), zkey, wasm, policy: policyFor(mode, width, clockId) };
}

export async function registry() {
  const poseidon = await buildPoseidon();
  const hash = (...values) => poseidon.F.toObject(poseidon(values));
  const outer = dense.siblings.slice(6).map(BigInt);
  const entries = Array.from({ length: 64 }, (_, actor) => {
    const leafIndex = LAST - 63n + BigInt(actor);
    return { leafIndex, secret: leafIndex === LAST ? 19013n : 1000000n + leafIndex,
      registrationSalt: leafIndex === LAST ? 8272363n : 3000000n + leafIndex };
  });
  const buildTree = removed => {
    const layers = [entries.map((member, i) => i === removed ? 0n : hash(member.secret, member.registrationSalt, 101n))];
    while (layers.at(-1).length > 1) {
      const previous = layers.at(-1);
      layers.push(Array.from({ length: previous.length / 2 }, (_, i) => hash(previous[i * 2], previous[i * 2 + 1])));
    }
    const root = outer.reduce((node, sibling) => hash(sibling, node), layers.at(-1)[0]);
    const paths = entries.map((member, i) => {
      if (i === removed) return null;
      const siblings = [...layers.slice(0, 6).map((row, level) => row[(i >> level) ^ 1]), ...outer];
      let node = hash(member.secret, member.registrationSalt, 101n);
      for (const [j, sibling] of siblings.entries()) {
        node = member.leafIndex & (1n << BigInt(j)) ? hash(sibling, node) : hash(node, sibling);
      }
      assert.equal(root, node);
      return { ...member, siblings, root };
    });
    return { root, paths };
  };
  const original = buildTree(-1);
  assert.equal(original.root, BigInt(dense.root));
  const revoked = buildTree(0);
  assert.notEqual(original.root, revoked.root);
  return [original, revoked];
}

export async function makeProof(artifact, membership, descriptor, prove) {
  const member = membership[descriptor.root].paths[descriptor.actor];
  assert(member, 'no witness for revoked member in new root');
  const scoped = scopeField(artifact.policy.policyId, scope);
  const msgHash = messageHash(messageFor(descriptor), nonceFor(descriptor));
  const { proof, publicSignals } = await prove({ ...member, timestamp: descriptor.tick, scope: scoped,
    message: msgHash, lane: descriptor.lane });
  assert.deepEqual(publicSignals.slice(artifact.policy.tags), [member.root, BigInt(descriptor.tick), scoped, msgHash].map(String));
  return encodeBody({ policyId: artifact.policy.policyId, vkHash: artifact.vkHash, root: member.root, tick: descriptor.tick,
    scope, msgHash, tags: publicSignals.slice(0, artifact.policy.tags).map(BigInt), proof });
}
