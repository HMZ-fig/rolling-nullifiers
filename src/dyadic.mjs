/**
 * Exact Direct Dyadic rolling-window schedule and invariant checks.
 *
 * Faithful to Section II ("Exact Conflict Schedules", Eq. 1 & Eq. 4) of
 * "Fixed Equality Labels for Exact Rolling Rate Limits":
 *
 *   For window width W >= 1 and integer tick t >= 0:
 *     b = floor(t / W),  x = t mod W,  m = ceil(log2(W))
 *     B_j(t) = ("boundary", b + bit_j(x), j, floor(x / 2^(j + 1)))  for 0 <= j < m
 *     L(t)   = (("block", b), B_0(t), ..., B_{m-1}(t))
 *
 *   Exact rolling-conflict invariant (for every integer W >= 1 and all ticks t, u >= 0):
 *     L(t) ∩ L(u) != ∅   <==>   |t - u| < W
 */

/**
 * Validate rolling window width W (positive safe integer >= 1).
 * @param {number} windowTicks
 * @returns {number}
 */
export function validateWindow(windowTicks) {
  if (!Number.isSafeInteger(windowTicks) || windowTicks < 1) {
    throw new RangeError(`windowTicks must be a safe integer >= 1 (received ${windowTicks})`);
  }
  return windowTicks;
}

/**
 * Validate discrete tick index t (non-negative safe integer >= 0).
 * @param {number} tick
 * @returns {number}
 */
export function validateTick(tick) {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError(`tick must be a non-negative safe integer (received ${tick})`);
  }
  return tick;
}

/**
 * Exact integer ceiling log2(W): smallest m >= 0 such that 2^m >= W.
 * Uses BigInt shifting to avoid floating-point rounding bugs near powers of two.
 * @param {number} windowTicks
 * @returns {number}
 */
export function bitWidth(windowTicks) {
  validateWindow(windowTicks);
  if (windowTicks === 1) return 0;
  let value = BigInt(windowTicks - 1);
  let bits = 0;
  while (value > 0n) {
    value >>= 1n;
    bits++;
  }
  return bits;
}

/**
 * Number of fixed equality labels emitted per tick by Direct Dyadic: 1 + ceil(log2(W)).
 * @param {number} windowTicks
 * @returns {number}
 */
export function labelCount(windowTicks) {
  return 1 + bitWidth(windowTicks);
}

/**
 * Long-horizon all-cuts lower bound (Theorem 1): smallest integer K >= 1 with 2^K >= W + K.
 * @param {number} windowTicks
 * @returns {{ windowTicks: number, lowerBound: number, dyadicLoad: number, optimalByAllCuts: boolean }}
 */
export function allCutsLowerBound(windowTicks) {
  validateWindow(windowTicks);
  const dyadicLoad = labelCount(windowTicks);
  if (windowTicks === 1) {
    return { windowTicks, lowerBound: 1, dyadicLoad: 1, optimalByAllCuts: true };
  }
  const wBig = BigInt(windowTicks);
  let k = 1;
  while ((1n << BigInt(k)) < wBig + BigInt(k)) {
    k++;
  }
  return {
    windowTicks,
    lowerBound: k,
    dyadicLoad,
    optimalByAllCuts: dyadicLoad === k,
  };
}

/**
 * Compute the exact Direct Dyadic label cover L(t) for tick t and window W.
 *
 * Also computes `circuitLabel` (BigInt) matching the canonical integer encoding used
 * in `circuits/authorization.circom` when W = 2^m (generalized with stride 2^m).
 *
 * @param {number} tick
 * @param {number} windowTicks
 * @returns {{
 *   tick: number,
 *   windowTicks: number,
 *   block: number,
 *   offset: number,
 *   bitWidth: number,
 *   labelCount: number,
 *   labels: Array<
 *     | { kind: 'block', slot: number, block: number, id: string, circuitLabel: bigint }
 *     | { kind: 'boundary', slot: number, boundary: number, bitIndex: number, bit: 0 | 1, prefix: number, id: string, circuitLabel: bigint }
 *   >,
 *   ids: string[]
 * }}
 */
export function dyadicCover(tick, windowTicks) {
  validateTick(tick);
  validateWindow(windowTicks);

  const block = Math.floor(tick / windowTicks);
  const offset = tick - block * windowTicks;
  const m = bitWidth(windowTicks);
  const count = 1 + m;

  const blockBig = BigInt(block);
  const offsetBig = BigInt(offset);
  const strideBig = 1n << BigInt(m);
  const countBig = BigInt(count);

  const labels = new Array(count);
  labels[0] = {
    kind: 'block',
    slot: 0,
    block,
    id: `block:${block}`,
    circuitLabel: blockBig * strideBig * countBig,
  };

  for (let j = 0; j < m; j++) {
    const jBig = BigInt(j);
    const bit = Number((offsetBig >> jBig) & 1n);
    const prefixBig = offsetBig >> (jBig + 1n);
    const prefix = Number(prefixBig);
    const boundary = block + bit;
    const shiftedPrefix = prefixBig << (jBig + 1n);
    const circuitLabel = ((BigInt(boundary) * strideBig) + shiftedPrefix) * countBig + BigInt(j + 1);

    labels[j + 1] = {
      kind: 'boundary',
      slot: j + 1,
      boundary,
      bitIndex: j,
      bit,
      prefix,
      id: `boundary:${boundary}:${j}:${prefix}`,
      circuitLabel,
    };
  }

  return {
    tick,
    windowTicks,
    block,
    offset,
    bitWidth: m,
    labelCount: count,
    labels,
    ids: labels.map((entry) => entry.id),
  };
}

/**
 * Return the list of label IDs shared between ticks t and u under window W.
 * Empty iff |t - u| >= W; non-empty iff |t - u| < W.
 * @param {number} tickA
 * @param {number} tickB
 * @param {number} windowTicks
 * @returns {string[]}
 */
export function sharedLabels(tickA, tickB, windowTicks) {
  const coverA = dyadicCover(tickA, windowTicks);
  const coverB = dyadicCover(tickB, windowTicks);
  const setA = new Set(coverA.ids);
  return coverB.ids.filter((id) => setA.has(id));
}

/**
 * Return whether ticks t and u share at least one Direct Dyadic equality label.
 * Guaranteed true iff |t - u| < W.
 * @param {number} tickA
 * @param {number} tickB
 * @param {number} windowTicks
 * @returns {boolean}
 */
export function coversOverlap(tickA, tickB, windowTicks) {
  return sharedLabels(tickA, tickB, windowTicks).length > 0;
}

/**
 * Return the at-most-two block indices that can hold live tags for `tick`,
 * together with the exclusive expiry cutoff `tick - windowTicks`
 * (an accepted tick u is live at t iff u > t - W).
 * @param {number} tick
 * @param {number} windowTicks
 * @returns {{ block: number, activeBlocks: number[], expiryCutoff: number }}
 */
export function activeWindowInfo(tick, windowTicks) {
  validateTick(tick);
  validateWindow(windowTicks);
  const block = Math.floor(tick / windowTicks);
  const activeBlocks = block > 0 ? [block - 1, block] : [0];
  return {
    block,
    activeBlocks,
    expiryCutoff: tick - windowTicks,
  };
}

/**
 * Exhaustively verify Direct Dyadic rolling-window invariants over a contiguous horizon:
 *   1. Every tick produces exactly 1 + ceil(log2(W)) unique label IDs and unique circuit labels.
 *   2. For every pair (t, u) in [startTick, startTick + horizon):
 *        (L(t) ∩ L(u) != ∅)  ===  (|t - u| < W)
 *   3. Circuit integer label overlap matches string label overlap identically.
 *
 * @param {number} windowTicks
 * @param {{ horizon?: number, startTick?: number }} [options]
 * @returns {{
 *   ok: boolean,
 *   windowTicks: number,
 *   startTick: number,
 *   horizon: number,
 *   labelCount: number,
 *   pairsChecked: number,
 *   overlappingPairs: number,
 *   disjointPairs: number,
 *   violation?: string
 * }}
 */
export function verifyDyadicInvariants(
  windowTicks,
  { horizon = Math.max(windowTicks * 3, windowTicks + 8), startTick = 0 } = {},
) {
  validateWindow(windowTicks);
  validateTick(startTick);
  if (!Number.isSafeInteger(horizon) || horizon < 1) {
    throw new RangeError(`horizon must be a safe integer >= 1 (received ${horizon})`);
  }

  const expectedLoad = labelCount(windowTicks);
  const covers = new Array(horizon);
  const idSets = new Array(horizon);
  const circuitSets = new Array(horizon);

  for (let i = 0; i < horizon; i++) {
    const tick = startTick + i;
    const cover = dyadicCover(tick, windowTicks);
    if (cover.labels.length !== expectedLoad) {
      return {
        ok: false,
        windowTicks,
        startTick,
        horizon,
        labelCount: expectedLoad,
        pairsChecked: 0,
        overlappingPairs: 0,
        disjointPairs: 0,
        violation: `Tick ${tick} produced ${cover.labels.length} labels, expected ${expectedLoad}`,
      };
    }
    const idSet = new Set(cover.ids);
    const circuitSet = new Set(cover.labels.map((l) => l.circuitLabel));
    if (idSet.size !== expectedLoad || circuitSet.size !== expectedLoad) {
      return {
        ok: false,
        windowTicks,
        startTick,
        horizon,
        labelCount: expectedLoad,
        pairsChecked: 0,
        overlappingPairs: 0,
        disjointPairs: 0,
        violation: `Tick ${tick} produced duplicate labels within a single cover`,
      };
    }
    covers[i] = cover;
    idSets[i] = idSet;
    circuitSets[i] = circuitSet;
  }

  let pairsChecked = 0;
  let overlappingPairs = 0;
  let disjointPairs = 0;

  for (let i = 0; i < horizon; i++) {
    const t = startTick + i;
    const setI = idSets[i];
    const cSetI = circuitSets[i];
    for (let j = i; j < horizon; j++) {
      const u = startTick + j;
      const expectedOverlap = Math.abs(t - u) < windowTicks;
      const actualOverlap = covers[j].ids.some((id) => setI.has(id));
      const actualCircuitOverlap = covers[j].labels.some((l) => cSetI.has(l.circuitLabel));

      pairsChecked++;
      if (actualOverlap) overlappingPairs++;
      else disjointPairs++;

      if (actualOverlap !== expectedOverlap || actualCircuitOverlap !== expectedOverlap) {
        return {
          ok: false,
          windowTicks,
          startTick,
          horizon,
          labelCount: expectedLoad,
          pairsChecked,
          overlappingPairs,
          disjointPairs,
          violation: `Invariant failed for ticks (${t}, ${u}) with W=${windowTicks}: expected overlap=${expectedOverlap}, got id=${actualOverlap}, circuit=${actualCircuitOverlap}`,
        };
      }
    }
  }

  return {
    ok: true,
    windowTicks,
    startTick,
    horizon,
    labelCount: expectedLoad,
    pairsChecked,
    overlappingPairs,
    disjointPairs,
  };
}
