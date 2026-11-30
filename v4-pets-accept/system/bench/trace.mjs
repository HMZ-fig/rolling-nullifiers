import { sha } from '../src/wire.mjs';

export const profiles = ['dyadic-64', 'aligned-64', 'dyadic-65536', 'aligned-65536'];
export const scope = sha('RN4/reporting/application');
export const clockId = sha('RN4/reporting/clock');

export function messageFor(descriptor) {
  return Buffer.from('private-report:' + (descriptor.logicalKey ?? descriptor.key) + ':anonymous-content');
}

export const nonceFor = descriptor => sha('RN4/fixture-nonce\0', Buffer.from(descriptor.logicalKey ?? descriptor.key));

// Each wave has one authoritative tick. Independent accepts and later attacks use separate waves.
export function trace(width, { seasons = 8, population = 64, retireAt = 4, conflicts = 32,
  duplicateCount = 16, malformedCount = 16, revocationProbes = 32, boundary = 4 } = {}) {
  const waves = [];
  const proofs = [];
  const add = (kind, tick, actor, lane, root, wave) => {
    const descriptor = { key: width + '-' + proofs.length, kind, tick, actor, lane, root };
    proofs.push(descriptor);
    wave.push({ kind, proof: proofs.length - 1 });
    return proofs.length - 1;
  };
  for (let season = 0; season < seasons; season++) {
    const tick = width * (1 + 3 * season) - 1;
    const root = Number(season >= retireAt);
    const actors = Array.from({ length: population }, (_, i) => i).filter(i => i !== 0 || !root);
    if (season === retireAt) waves.push({ tick, rotate: 1 });
    const normal = [];
    for (let lane = 0; lane < 4; lane++) for (const actor of actors) add('lawful', tick, actor, lane, root, normal);
    waves.push({ tick, requests: normal });

    const adverse = [];
    for (const actor of actors.slice(0, conflicts)) add('sameLane', tick, actor, 0, root, adverse);
    for (let i = 0; i < duplicateCount; i++) adverse.push({ kind: 'duplicate', proof: normal[i % normal.length].proof });
    const kinds = ['badNonce', 'badPayload', 'malformed', 'badG2', 'badProof'];
    for (let i = 0; i < malformedCount; i++) adverse.push({ kind: kinds[i % kinds.length], proof: normal[i % normal.length].proof });
    if (root && revocationProbes) {
      const old = add('revoked', tick, 0, 0, 0, adverse);
      for (let i = 1; i < revocationProbes; i++) adverse.push({ kind: 'revoked', proof: old });
    }
    waves.push({ tick, requests: adverse });

    const edge = [];
    for (const actor of actors.slice(0, boundary)) add('crossBoundary', tick + 1, actor, 1, root, edge);
    waves.push({ tick: tick + 1, requests: edge });
    const retry = edge.map(event => ({ kind: 'staleRetry', proof: event.proof }));
    for (const [i, actor] of actors.slice(0, boundary).entries()) {
      const proof = add('freshRetry', tick + 2, actor, 4, root, retry);
      proofs[proof].logicalKey = proofs[edge[i].proof].key;
    }
    waves.push({ tick: tick + 2, requests: retry });
  }
  return { width, proofs, waves };
}

export function testTrace(width = 64) {
  return trace(width, { seasons: 4, population: 13, retireAt: 1, conflicts: 4,
    duplicateCount: 3, malformedCount: 7, revocationProbes: 3, boundary: 2 });
}
