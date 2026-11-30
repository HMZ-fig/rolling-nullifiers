# Direct Dyadic confidential reporting relay

The relay enforces eight reports per enrolled seed and rolling window. It keeps admission and order private while delivering accepted application content to a durable public feed. Aligned admission is the comparison condition and can grant extra uses across an epoch boundary.

## Protocol and observer boundary

The server binds to IPv4 loopback. Clients verify a pinned self-signed certificate using TLS 1.3 and authenticate with an independent 32-byte bearer credential. This is authenticated HTTPS without client certificates. The bearer controls access to the confidential submission boundary. Groth16 controls membership and the hidden lane. The harness provisions its certificate locally with OpenSSL and never disables peer verification.

The private ingress body is a big-endian uint32 message length followed by raw message bytes, nonce32 and the unsigned canonical v3 proof body. That body contains the root, tick, scope, policy and VK pins, canonical message field, ordered tags and affine Groth16 points. Before reading the body the relay checks authentication, content length and admission capacity. At most eight uploads or waiting/in-flight requests hold slots in the measured configuration. Overflow returns coarse HTTP 503 before application body allocation or enqueueing. The 4,096-byte message cap gives maximum Direct Dyadic request bodies of 4,786 bytes at W=64 and 5,106 bytes at W=65,536. These ingress bodies carry no clock table pin.

The relay parses the public fields and recomputes the SHA-512 hash-to-field of the nonce and raw bytes. Only after it matches the proof's message field does the sequencer read the authoritative clock and require equality with the declared tick. It signs the next contiguous position with Ed25519, covering the position and the canonical body's digest, including tick and proof. The verifier enforces bound payload, scalar and coordinate canonicality, BN254 subgroup membership, current root, duplicate detection and Groth16 verification before accepting. It independently checks payload binding on the internal signed path. The relay does not retimestamp a stale proof. An application must obtain a fresh proof for the new tick and may also change lanes.

The public NDJSON feed has exactly three fields. Its public ID is a fresh opaque 256-bit value, its coarse bucket is the accepted tick divided by W and rounded down, and its payload is base64 of the accepted raw bytes. The projection copies no proof, tags, exact tick, ticket, position, receipt, status or pending/rejected body. The conformance test checks the chosen payload multiset, checks that public IDs differ from internal receipt IDs, and searches for encoded tags and never-accepted payloads. An application author can intentionally embed arbitrary bytes in accepted message content, so the tested guarantee concerns what the relay discloses from its private request envelope. Traffic analysis and the submitter's coarse private receipt are outside the public feed experiment. The benchmark diagnostics hook and raw WAL are trusted and private.

## Durability, revocation and retention

One local writer lease covers the decision WAL and public append file. The accepted WAL frame contains all quota tags, the application bytes, coarse metadata and a fresh unpublished outbox item. The relay fsyncs that frame before applying it. Publication writes and fsyncs the projected public row, then writes a separate durable outbox acknowledgement. The acknowledgement advances no canonical sequence. After restart the relay drains pending outbox items before serving. It either publishes the missing row or recognizes the same already durable ID and content. This makes a crash before publication recoverable and a crash after publication idempotent. The log repairs an incomplete terminal frame and the feed repairs an incomplete final line. Invalid complete records fail closed.

A checkpoint failure leaves a committed decision and reports `COMMITTED_CHECKPOINT_DEFERRED` privately. It does not turn an accepted WAL decision into a normal rejection. If publication I/O fails, the accepted decision stays pending and the relay stops further admission until recovery. Public readers should expose complete durable records and keep writable append state private.

Immediate rotation is a signed transition in the same sequence and can invalidate the retired root at the same tick. It preserves the rate index. The fixture independently rebuilds the final 64-leaf subtree of the populated depth-20 registry from its original leaf commitments and rechecks all 64 full Merkle paths to the pinned root. It builds a second snapshot with the revoked leaf replaced by a vacancy marker and rechecks paths for the 63 remaining members. The live test accepts an old-root member immediately before rotation, rejects the retired root at the next position in the same tick, and accepts a surviving member against the new root at that tick.

Accepted IDs and private receipts expire once `tick <= currentTick - W` as durable order advances. Tick and position monotonicity prevent expired envelopes from entering again. The unsigned relay path also rejects stale ticks before signing. Pending publication survives this eviction. The tag index keeps the current and previous blocks and applies the exact per-tag cutoff. Both inspection layers return deeply frozen copies. Snapshots retain live receipt and accepted-ID maps plus pending publication. The WAL and the public feed still grow with history, and replay maintains an in-memory index of public IDs.

The crash result is scoped to one authoritative writer on trusted local storage with fsync. It covers process death and does not establish replicated finality, arbitrary disk rollback protection, external application side effects or newly created Windows directory-entry durability after power loss. Production requires independently verified Groth16 ceremony provenance and protected credentials. The measured circuits reuse the archived uncontributed v2 development keys.

[Relay service](src/relay_service.mjs) · [Durable store](src/durable_store.mjs) · [Public feed](src/public_feed.mjs) · [Conformance runner](test/test_relay_v4.mjs)

## Measurement design

Each timed run holds one live relay, one persistent WAL and one public feed throughout its trace. There are no per-window or per-batch store resets. The two rounds use seeded, counterbalanced Direct Dyadic and Aligned ordering at both widths. At each width the schemes receive the same tick waves, actors, raw messages, nonce assignments and arrival schedule, with scheme-specific proofs. Up to eight HTTPS requests are outstanding per batch. Admission serializes signing, verification, decision commit and publication. A separate saturation probe fills the eight admission slots with incomplete uploads, sends four excess full requests and then aborts the held uploads. It is measured separately.

A trusted experiment clock advances between waves using private process control, allowing wide-window elapsed-time experiments without sleeping through real 65,536-tick gaps. No client request can set it. The control plane performs one actual immediate revocation per run and the traffic includes old-root probes. The trace sends a fresh reticked proof for the same logical message/nonce after the stale attempt. The aligned baseline may already have accepted that boundary message. A conforming client that received the first acceptance would generally suppress the retry, but matching the attempted trace exposes the policy difference. The conformance suite separately measures live generation of one reticked proof.

The reference FIFO uses the known test credential and chosen lane, applying both the exact eight-use quota and lane occupancy within the live interval. This gives attempt-level comparison even for deliberately colliding lanes. A capacity-only plaintext oracle can permit such a request when another lane is free. The retry experiment tests that distinction.

The archived proofs use genuine Circom WASM witnesses and the pinned v2 proving keys. The optional local Go adapter computes the same randomized Groth16 QAP and MSMs. Each native shard checked its first proof with snarkjs, and every eligible timed packet reached the real snarkjs verifier. No accepted proof is reused within a timed history. Separate A/B trials reuse the same frozen 64-credential trace and proof pool. The registry has 1,048,576 synthetic leaves and the workload exercises 64 credential paths. It does not model a million active clients, live end-user proving or wide-area network load.

## Frozen results

<!-- RESULTS_BEGIN -->
Host AMD Ryzen 7 H 255 w/ Radeon 780M Graphics, Node v22.23.2, 16 logical CPUs.
Trial order was Aligned RLN 64 round 1, Direct Dyadic 64 round 1, Direct Dyadic 65,536 round 1, Aligned RLN 65,536 round 1, Aligned RLN 65,536 round 2, Direct Dyadic 65,536 round 2, Direct Dyadic 64 round 2, Aligned RLN 64 round 2.

| Trial | Requests | Accept / reject | Real Groth16 | Requests/s | Accepts/s | Rejects/s | E2E P50 / P95 / P99 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Aligned RLN 64 R1 | 2,767 | 2,095 / 672 | 2,375 | 37.54 | 28.42 | 9.12 | 110.30 / 247.24 / 261.41 |
| Direct Dyadic 64 R1 | 2,767 | 2,063 / 704 | 2,375 | 35.45 | 26.43 | 9.02 | 114.21 / 264.67 / 276.38 |
| Direct Dyadic 65,536 R1 | 2,767 | 2,063 / 704 | 2,375 | 34.67 | 25.85 | 8.82 | 116.13 / 266.91 / 301.34 |
| Aligned RLN 65,536 R1 | 2,767 | 2,095 / 672 | 2,375 | 36.43 | 27.59 | 8.85 | 115.83 / 253.02 / 269.85 |
| Aligned RLN 65,536 R2 | 2,767 | 2,095 / 672 | 2,375 | 37.18 | 28.15 | 9.03 | 111.33 / 249.68 / 263.77 |
| Direct Dyadic 65,536 R2 | 2,767 | 2,063 / 704 | 2,375 | 36.48 | 27.20 | 9.28 | 112.44 / 254.21 / 273.23 |
| Direct Dyadic 64 R2 | 2,767 | 2,063 / 704 | 2,375 | 36.65 | 27.32 | 9.32 | 108.14 / 254.49 / 271.52 |
| Aligned RLN 64 R2 | 2,767 | 2,095 / 672 | 2,375 | 38.40 | 29.07 | 9.33 | 106.58 / 241.04 / 256.37 |

Across the eight continuous histories the driver checked 22,136 timed HTTPS requests and 19,000 real Groth16 calls. Each profile shipped 2,356 distinct proof statements. Each timed trial used 2,355 of them, holding one fresh statement aside for the separate crash experiment. Some attempts were rejected before proof verification. The honest registry had 1,048,576 committed leaves and each trial exercised 64 distinct credentials.

| Attempt type | Requests per trial |
| --- | ---: |
| lawful | 2,032 |
| badProof | 24 |
| sameLane | 256 |
| duplicate | 128 |
| malformed | 24 |
| badNonce | 32 |
| badG2 | 24 |
| badPayload | 24 |
| crossBoundary | 32 |
| freshRetry | 31 |
| staleRetry | 32 |
| revoked | 128 |

Each trial also issued one authenticated rotation through private control. The 128 revoked-root probes are part of the HTTPS stream. They are not 128 separate rotations.

| Profile | Requests/s mean ± SD | E2E P50 mean ± SD ms | P95 mean ± SD ms | P99 mean ± SD ms |
| --- | ---: | ---: | ---: | ---: |
| Direct Dyadic 64 | 36.05 ± 0.85 | 111.17 ± 4.29 | 259.58 ± 7.20 | 273.95 ± 3.44 |
| Aligned RLN 64 | 37.97 ± 0.61 | 108.44 ± 2.64 | 244.14 ± 4.39 | 258.89 ± 3.56 |
| Direct Dyadic 65,536 | 35.57 ± 1.28 | 114.29 ± 2.61 | 260.56 ± 8.98 | 287.28 ± 19.88 |
| Aligned RLN 65,536 | 36.81 ± 0.53 | 113.58 ± 3.18 | 251.35 ± 2.36 | 266.81 ± 4.30 |

The dispersion is sample standard deviation over two runs per profile. The counterbalanced schedule limits confounding from persistent run order but two samples do not identify a causal performance difference.

| Profile | Stage | Samples | P50 / P95 / P99 ms |
| --- | --- | ---: | ---: |
| Direct Dyadic 64 | New TLS handshake | 16 | 8.62 / 10.92 / 10.92 |
| Direct Dyadic 64 | Accepted E2E | 4,126 | 136.36 / 263.55 / 276.45 |
| Direct Dyadic 64 | Rejected E2E | 1,408 | 62.90 / 152.40 / 191.85 |
| Direct Dyadic 64 | Read admitted HTTPS body | 5,534 | 0.11 / 0.22 / 0.33 |
| Direct Dyadic 64 | Wait for sequencer | 5,534 | 0.00 / 0.01 / 0.01 |
| Direct Dyadic 64 | Decode, message/nonce check and tick | 5,534 | 0.10 / 0.18 / 0.27 |
| Direct Dyadic 64 | Ed25519 signing | 5,310 | 0.13 / 0.25 / 0.33 |
| Direct Dyadic 64 | Decode proof and subgroup checks | 4,750 | 10.45 / 13.22 / 14.69 |
| Direct Dyadic 64 | Groth16 verification | 4,750 | 17.50 / 20.34 / 21.61 |
| Direct Dyadic 64 | WAL append, fsync and apply | 5,310 | 1.05 / 1.67 / 2.18 |
| Direct Dyadic 64 | Checkpoint | 40 | 3.88 / 5.63 / 5.88 |
| Direct Dyadic 64 | Feed fsync and WAL acknowledgement | 4,126 | 1.72 / 2.37 / 2.83 |
| Direct Dyadic 64 | Server handler through reply | 5,534 | 31.26 / 36.30 / 38.88 |
| Aligned RLN 64 | New TLS handshake | 16 | 7.61 / 9.86 / 9.86 |
| Aligned RLN 64 | Accepted E2E | 4,190 | 127.79 / 248.26 / 260.96 |
| Aligned RLN 64 | Rejected E2E | 1,344 | 60.00 / 143.89 / 181.20 |
| Aligned RLN 64 | Read admitted HTTPS body | 5,534 | 0.11 / 0.24 / 0.35 |
| Aligned RLN 64 | Wait for sequencer | 5,534 | 0.00 / 0.01 / 0.01 |
| Aligned RLN 64 | Decode, message/nonce check and tick | 5,534 | 0.09 / 0.17 / 0.25 |
| Aligned RLN 64 | Ed25519 signing | 5,310 | 0.13 / 0.26 / 0.36 |
| Aligned RLN 64 | Decode proof and subgroup checks | 4,750 | 10.26 / 12.74 / 14.13 |
| Aligned RLN 64 | Groth16 verification | 4,750 | 16.00 / 18.62 / 19.75 |
| Aligned RLN 64 | WAL append, fsync and apply | 5,310 | 1.03 / 1.62 / 2.11 |
| Aligned RLN 64 | Checkpoint | 40 | 3.12 / 4.33 / 4.63 |
| Aligned RLN 64 | Feed fsync and WAL acknowledgement | 4,190 | 1.70 / 2.38 / 2.79 |
| Aligned RLN 64 | Server handler through reply | 5,534 | 29.61 / 34.25 / 36.14 |
| Direct Dyadic 65,536 | New TLS handshake | 16 | 8.99 / 13.69 / 13.69 |
| Direct Dyadic 65,536 | Accepted E2E | 4,126 | 138.11 / 265.64 / 288.21 |
| Direct Dyadic 65,536 | Rejected E2E | 1,408 | 61.28 / 159.37 / 196.05 |
| Direct Dyadic 65,536 | Read admitted HTTPS body | 5,534 | 0.11 / 0.24 / 0.34 |
| Direct Dyadic 65,536 | Wait for sequencer | 5,534 | 0.00 / 0.01 / 0.01 |
| Direct Dyadic 65,536 | Decode, message/nonce check and tick | 5,534 | 0.12 / 0.21 / 0.33 |
| Direct Dyadic 65,536 | Ed25519 signing | 5,310 | 0.13 / 0.25 / 0.38 |
| Direct Dyadic 65,536 | Decode proof and subgroup checks | 4,750 | 10.39 / 13.26 / 15.44 |
| Direct Dyadic 65,536 | Groth16 verification | 4,750 | 17.72 / 20.88 / 23.83 |
| Direct Dyadic 65,536 | WAL append, fsync and apply | 5,310 | 1.04 / 1.73 / 2.57 |
| Direct Dyadic 65,536 | Checkpoint | 40 | 5.02 / 7.89 / 9.41 |
| Direct Dyadic 65,536 | Feed fsync and WAL acknowledgement | 4,126 | 1.66 / 2.53 / 3.84 |
| Direct Dyadic 65,536 | Server handler through reply | 5,534 | 31.42 / 37.28 / 43.51 |
| Aligned RLN 65,536 | New TLS handshake | 16 | 9.33 / 12.94 / 12.94 |
| Aligned RLN 65,536 | Accepted E2E | 4,190 | 131.13 / 254.64 / 269.58 |
| Aligned RLN 65,536 | Rejected E2E | 1,344 | 59.64 / 154.15 / 190.92 |
| Aligned RLN 65,536 | Read admitted HTTPS body | 5,534 | 0.10 / 0.20 / 0.30 |
| Aligned RLN 65,536 | Wait for sequencer | 5,534 | 0.00 / 0.00 / 0.01 |
| Aligned RLN 65,536 | Decode, message/nonce check and tick | 5,534 | 0.09 / 0.15 / 0.22 |
| Aligned RLN 65,536 | Ed25519 signing | 5,310 | 0.13 / 0.19 / 0.28 |
| Aligned RLN 65,536 | Decode proof and subgroup checks | 4,750 | 10.58 / 12.94 / 14.77 |
| Aligned RLN 65,536 | Groth16 verification | 4,750 | 16.56 / 19.33 / 21.23 |
| Aligned RLN 65,536 | WAL append, fsync and apply | 5,310 | 1.06 / 1.67 / 2.56 |
| Aligned RLN 65,536 | Checkpoint | 40 | 3.12 / 3.85 / 4.13 |
| Aligned RLN 65,536 | Feed fsync and WAL acknowledgement | 4,190 | 1.78 / 2.56 / 3.52 |
| Aligned RLN 65,536 | Server handler through reply | 5,534 | 30.43 / 35.09 / 39.58 |

Each stage row pools the recorded durations from two replicates. Rejected proof-point decoding contributes to E2E latency and has no standalone subgroup sample. TLS handshakes are fresh connection samples and keep-alive requests do not repeat them. The wall-clock request rate includes wave control, and the end-to-end latency includes client transport and queueing. Median component times do not add to the end-to-end median.

| Trial | Peak live tags | Peak live receipts | Final / sampled peak snapshot KiB | WAL MiB | Feed MiB | Peak sampled RSS MiB | Pressure 503 P50 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Aligned RLN 64 R1 | 264 | 347 | 91.9 / 106.3 | 1.50 | 0.34 | 125.68 | 11.29 |
| Direct Dyadic 64 R1 | 1,820 | 347 | 202.3 / 217.5 | 2.27 | 0.34 | 126.09 | 8.43 |
| Direct Dyadic 65,536 R1 | 4,420 | 347 | 400.1 / 418.0 | 3.59 | 0.34 | 125.58 | 8.53 |
| Aligned RLN 65,536 R1 | 264 | 347 | 94.1 / 108.8 | 1.51 | 0.35 | 124.27 | 10.46 |
| Aligned RLN 65,536 R2 | 264 | 347 | 94.1 / 108.8 | 1.51 | 0.35 | 126.22 | 10.48 |
| Direct Dyadic 65,536 R2 | 4,420 | 347 | 400.1 / 418.0 | 3.59 | 0.34 | 126.18 | 6.74 |
| Direct Dyadic 64 R2 | 1,820 | 347 | 202.3 / 217.5 | 2.27 | 0.34 | 126.15 | 7.93 |
| Aligned RLN 64 R2 | 264 | 347 | 91.9 / 106.3 | 1.50 | 0.34 | 126.30 | 7.36 |

Every pressure probe returned 503 for all four excess packets without an order signature, Groth16 call or commit. Receipt and snapshot measurements are sampled at wave boundaries. The raw timeline shows decreases after old windows expire.

### Live recovery and privacy checks

| Test interruption | Feed rows before restart | Pending | Pushed / deduplicated on restart | Feed rows after retry |
| --- | ---: | ---: | ---: | ---: |
| partial | 0 | 0 | 0 / 0 | 1 |
| synced | 0 | 1 | 1 / 0 | 1 |
| afterFeedSync | 1 | 1 | 0 / 1 | 1 |

| Separate accept-heavy recovery | Accepted recovered | WAL frames replayed | Store + feed reopen ms | Pending drain ms |
| --- | ---: | ---: | ---: | ---: |
| full | 2,064 | 4,720 | 100.36 | 5.65 |
| checkpoint | 2,064 | 104 | 20.04 | 7.90 |

The heavy crash happened after fsync of an additional genuine accept and before any feed write for that item. A private copy of the same crashed WAL and feed without its checkpoint measures full replay. The original store measures checkpoint-assisted replay. Both recovered the same pending item exactly once and a TLS retry did not trigger Groth16. The recovery timings exclude spawning Node and constructing its curve engine.

The deterministic mixed conformance history agreed on 285 of 285 requests and recovered twice mid-stream. It published 204 expected rows and checked 2994 candidate tag encodings for unintended exposure. Separate cases verified mutation resistance, binding and backpressure with zero Groth16 calls, independent twist subgroup rejection, same-tick revocation, TTL and deferred checkpoint status.

The simpler capacity-only FIFO found zero violations in the accepted history. It would have permitted 24 same-lane failures with a free lane available. This separates rolling capacity from the prover’s lane choice.

A same-lane submission at tick 64 conflicted. After the tick advanced to 65, resubmitting its old proof stopped before signing. Generating a new proof online for the same message and nonce took 1665.59 ms in that run. Only the correctly reticked submission was published.

| Frozen numeric input | SHA-256 |
| --- | --- |
| bench/long-lived-results.json | 933070565674634d10b572ea428efb7733a1c15abc8ef0f506f9a1d2f0ba3e93 |
| test/relay-v4-results.json | f4836aaf0447d3aafa280e85bd93af4d3dca2ac611d09ebdafb7decae8f9a185 |

<!-- RESULTS_END -->

[Raw workload JSON](bench/long-lived-results.json) · [Raw conformance JSON](test/relay-v4-results.json) · [Archived proofs](bench/proof-pools/) · [Input pins](PINNED-INPUTS.json)

## Offline reproduction

Use the installed Node 22 dependencies and local OpenSSL on PATH. The proof pools are shipped, so regeneration is optional. The native adapter uses cached gnark-crypto 0.18.0 and bitset 1.22.0. For an offline rebuild configure Go's build cache and temporary directory under `run-cache` and disable its proxy, checksum service and telemetry. The standard snarkjs preparation path also works without Go. Fresh proofs are randomized.

~~~powershell
$system = 'research/rolling-nullifiers/v4-pets-accept/system'
node "$system/test/test_relay_v4.mjs"
node "$system/bench/run_long_lived_eval.mjs"
node "$system/bench/render_report.mjs"
node "$system/verify_integrity.mjs" --write
node "$system/verify_integrity.mjs"
~~~

The integrity checker reads only this system tree's manifest and explicitly pinned read-only v2 WASM, proving keys, verification keys, registry metadata and the Phase-1 backup. It never inventories sibling workspaces or prompts. Runtime TLS keys, trial stores and generated native build files under `run-cache` are excluded. This report's generated tables and listed run digests come from the exact checked-in JSON files. Re-run the renderer and checksums after any new measurement. [SHA256SUMS](SHA256SUMS)
