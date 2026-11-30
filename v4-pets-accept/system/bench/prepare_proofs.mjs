import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { WitnessCalculatorBuilder } from 'circom_runtime';
import { buildBn128 } from 'ffjavascript';
import { groth16 } from 'snarkjs';
import { circuit, makeProof, registry } from './fixtures.mjs';
import { testTrace, trace, profiles } from './trace.mjs';

const args = process.argv.slice(2);
const unit = args[0] === 'piece';
const small = args.includes('--test');
const retick = args.includes('--retick');
const nativeArg = args.find(arg => arg.startsWith('--native='));
const base = new URL(retick ? '../run-cache/retick-pools/' :
  nativeArg ? '../run-cache/native-pools/' : '../run-cache/pools/', import.meta.url);
mkdirSync(base, { recursive: true });
const label = profile => profile + (small ? '-test' : '');
const workerPath = fileURLToPath(import.meta.url);

if (unit) {
  const [, profile, indexText, totalText] = args;
  const index = Number(indexText);
  const total = Number(totalText);
  const artifact = circuit(profile);
  const plan = small ? testTrace(artifact.width) : trace(artifact.width);
  const membership = await registry();
  const calculator = await WitnessCalculatorBuilder(readFileSync(artifact.wasm));
  globalThis.curve_bn128 = await buildBn128(true);
  const path = new URL(label(profile) + '-' + index + '-' + total + '.ndjson', base);
  const previous = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const seen = new Set(previous.map(row => row.index));
  const native = nativeArg ? spawn(nativeArg.slice(9), [artifact.zkey], { windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, GOMAXPROCS: '2' } }) : null;
  const exited = native ? once(native, 'exit') : null;
  const output = native ? createInterface({ input: native.stdout })[Symbol.asyncIterator]() : null;
  const key = native ? null : Uint8Array.from(readFileSync(artifact.zkey));
  const vk = JSON.parse(artifact.vkBytes);
  let first = true;
  const prove = async input => {
    const witness = await calculator.calculateWTNSBin(input);
    if (!native) return groth16.prove(key, witness);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(witness.length);
    native.stdin.write(length);
    await new Promise((ok, fail) => native.stdin.write(witness, error => error ? fail(error) : ok()));
    const answer = await output.next();
    assert(!answer.done, 'native prover stopped before emitting a proof');
    const result = JSON.parse(answer.value);
    if (first) {
      assert(await groth16.verify(vk, result.publicSignals, result.proof), 'native output failed snarkjs verification');
      first = false;
    }
    return result;
  };
  try {
    for (let i = index; i < plan.proofs.length; i += total) {
      if (seen.has(i) || (retick && plan.proofs[i].kind !== 'freshRetry')) continue;
      const started = performance.now();
      const body = await makeProof(artifact, membership, plan.proofs[i], prove);
      appendFileSync(path, JSON.stringify({ index: i, body: body.toString('hex'), proofMs: performance.now() - started }) + '\n');
    }
  } finally {
    if (native) {
      native.stdin.end();
      const [status] = await exited;
      assert.equal(status, 0);
    }
  }
  console.log(label(profile), index, retick ? 'prepared reticks' : 'prepared proof shard');
} else {
  const jobs = Math.min(16, Number(args.find(arg => arg.startsWith('--jobs='))?.slice(7) ?? 8));
  assert(Number.isInteger(jobs) && jobs > 0);
  const selected = args.filter(s => profiles.includes(s));
  const all = selected.length ? selected : small ? ['dyadic-64'] : profiles;
  for (const profile of all) {
    const start = performance.now();
    await Promise.all(Array.from({ length: jobs }, (_, i) => new Promise((resolve, reject) => {
      const task = spawn(process.execPath, [workerPath, 'piece', profile, String(i), String(jobs),
        ...(small ? ['--test'] : []), ...(retick ? ['--retick'] : []),
        ...(nativeArg ? [nativeArg] : [])], { stdio: 'inherit', windowsHide: true });
      task.once('error', reject);
      task.once('exit', code => code ? reject(new Error('proof worker ' + i + ' exited ' + code)) : resolve());
    })));
    console.log(label(profile), 'pool ready after', Math.round(performance.now() - start), 'ms');
  }
}
