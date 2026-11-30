# Exact Anonymous Rolling Rate Limits with Pre-Generable Proofs: Tight Local-Cover Bounds and a Confidential Reporting Relay

Anonymous submission

## Abstract

An anonymous credential can spend twice its aligned epoch quota around an epoch boundary. Direct Dyadic enforces a cap of \(q\) accepts per enrolled seed and scope in every \(W\)-tick window and supports independent proof preparation for a fixed tick, lane and registry snapshot. For history-independent public equality tags, a global cut count gives \(2^K\ge W+K\) at load \(K\). Integer certificates and a dyadic upper bound determine the exact long-horizon optimum for \(2\le W\le16\). We prove unlinkability for matched accepted-only schedules and simulate a fixed active view that exposes tag equalities, including links through rejected attempts. A bounded Type-III model separates communication from public table size and verifier work. Our primary evaluation uses a confidential TLS 1.3 reporting relay with a durable outbox and a payload-only public feed. Eight continuous histories with 64 active credentials per trial process 22,136 HTTPS requests and 19,000 real Groth16 verifications. Each profile has 2,356 distinct proof statements, with zero accepted proof reuse within a history. At \(W=65{,}536\), Direct Dyadic reaches 4,420 peak live tags and \(35.57\pm1.28\) requests/s across two runs. An accept-heavy local process crash recovers 2,064 accepts, with one durable row per committed outbox item. Mixed conformance agrees on 285/285 decisions. The field-level public-feed check finds none of 2,994 candidate tag encodings in the projected fields. An archived local signed-admission microbenchmark separately records 120,000 commits with 625 independent 16-request histories per profile. Both evaluations use development Groth16 keys.

## 1. Introduction

An anonymous reporting relay allows each enrolled user eight prioritized abuse reports per minute. An aligned policy can accept eight reports at tick 59 and eight at tick 60. These are 16 reports in one second, all in \((60-60,60]\). A coalition can exploit that boundary to gain twice the intended one-minute priority. A plaintext per-credential FIFO prevents the burst but gives its operator a stable identifier. Private re-issuance can encode the same rolling rule but introduces a causal dependency on the previous spend. Our protocol instead fixes a public schedule of overlapping labels and lets an anonymous user pre-generate independently authenticated tag vectors.

The 60-tick minute is illustrative. The deployed circuit profile uses \(q=8\) and supports the tested power-of-two widths \(64,1{,}024,65{,}536\). The primary TLS experiment measures 64 and 65,536. The archived admission benchmark covers all three direct widths. With seconds as ticks, width 64 gives a 64-second window. The experiment advances a trusted clock between waves. A target deployment must choose the tick duration and provide the intended tick and root early enough to generate a proof and meet its submission deadline. The one live retick measured 1665.59 ms (about 1.67 s) of proof generation, already longer than a one-second tick. Pre-generation, shared-lane coordination, and explicit retry scheduling are therefore substantive design choices.

The contributions are a sharp local-cover result on small widths and a general additive-one bound, a conditional privacy proof that accounts for rejected-attempt linkage, and a loopback relay implementation that exercises the confidentiality and publication boundary under mixed traffic and process crashes. Low upload is a separate theoretical axis. Type-III clock tables trade verifier computation and setup for communication in an explicitly restricted algebraic model.

## 2. Exact rolling quotas and the local cover theorem

**Model.** For each scope, the service accepts at most \(q\) requests per enrolled seed in \((t-W,t]\), for every canonical tick \(t\). Times are integers and a sequence number orders requests sharing a tick. A **lane** is one of \(q\) independent single-use namespaces. For a fixed seed, scope and lane, the prover can compute a finite label set \(L(t)\) from \(t\) and fixed public parameters without seeing any earlier spend. The equality model requires \(L(t)\cap L(u)\ne\varnothing\) exactly when \(|t-u|<W\). This includes same-tick replay. We measure \(\max_t |L(t)|\) over \(N\) consecutive ticks. A label's support is a clique in \(P_N^{W-1}\), the graph adjoining ticks at positive distance at most \(W-1\). The supports must cover every edge. Conversely, assign one label per covering clique and one singleton at an isolated vertex to handle replay. This is the local clique-cover parameter of Javadi, Maleki and Omoomi with an isolated-vertex replay convention. The argument applies to public exact equality and history-independent generation. [Javadi, Maleki and Omoomi, §5][javadi]

**Theorem 1 (global and finite bounds).** Let \(W\ge2\), and let \(K\) be the load of any such cover. For \(N\ge2W\),

\[
 2^K \;\ge\; W+K-\frac{(W-1)K(2W-1)}{N-2W+1}.
 \tag{1}
\]

On \(N=MW\) ticks with \(M\ge2\) and \(a=M/(M-1)\),

\[
 K\;\ge\;\frac1a\log_2\!\left(W-2+2^{1+a}\right).
 \tag{2}
\]

For \(W=2^m\), load \(K\le m\) also requires \(2M\le Wm\). Thus \(2^K\ge W+K\) for arbitrarily large \(N\). For all \(N\) there is a cover of load \(1+\lceil\log_2 W\rceil\). If \(W>2^m-m\) for \(m=\lceil\log_2 W\rceil\), that upper bound is attained for sufficiently large \(N\). Otherwise the general bounds differ by at most one. Here the long-horizon minimum is the least load that works for all finite \(N\), regardless of whether different horizons use different covers.

**Proof.** At a cut with \(W\) ticks on each side, let \(A_i,B_i\) be the cross-cut labels of the left and right ticks at offset \(i\) in their respective blocks. Then \(A_i\cap B_i=\varnothing\) because equal offsets are at distance \(W\), while \(A_i\cap B_j\ne\varnothing\) for \(i>j\). Independently color each label with a fair bit. The event that all labels in \(A_i\) receive 0 and all in \(B_i\) receive 1 has probability \(2^{-d_i}\) for \(d_i=|A_i|+|B_i|\). These events are pairwise disjoint because the larger left offset and the smaller right offset share a label prescribed opposite colors. Therefore \(\sum_i 2^{-d_i}\le 1\), a Hansel-type inequality for the staircase. [Alon][alon]

Multiply by \(2^K\) and use \(2^x\ge1+x\) for integral \(x=K-d_i\) to get \(\sum_i d_i\ge W(1+K)-2^K\). Each occurrence of a label contributes at at most \(W-1\) cuts because its support has span at most \(W-1\). The \(C=N-2W+1\) eligible cuts therefore satisfy \(C[W(1+K)-2^K]\le(W-1)NK\). Rearranging gives (1).

For (2), partition into \(M\) aligned blocks. A cross-cut label crosses at most one aligned boundary. Each block's extreme ticks force a local label wholly contained in that block. Thus the sum of \(d_i\) over the \(M-1\) boundaries is at most \(M(K-1)\) for either extreme offset, and \(MK\) for every other offset. Averaging the cut inequalities and using convexity of \(2^{-x}\) at each fixed offset gives \(1\ge 2^{-aK}(W-2+2^{1+a})\). For \(W=2^m\), convexity within each boundary also gives \(\sum_i d_i\ge Wm\). The aligned budget is at most \(M(WK-2)\). Using \(K\le m\) gives \(2M\le Wm\). For example, (1) excludes load six at \(W=64,N=8{,}129\). The aligned count already excludes it on 193 full blocks.

For the upper bound, let \(m=\lceil\log_2 W\rceil\), write \(t=bW+x\) and use the following ordered tuple:
\[
  L(t)=\big((\mathrm{block},b),\
  (\mathrm{boundary},b+\operatorname{bit}_j(x),j,\lfloor x/2^{j+1}\rfloor)_{j=0}^{m-1}\big).
  \tag{3}
\]
For adjacent blocks with offsets \(x,y\), their time separation is \(W+y-x\). If \(x>y\), the highest differing bit gives left bit one and right bit zero and an equal higher prefix. Exactly this comparison produces a common boundary label across the cut. For \(x\le y\) no such bit exists. The block label covers within-block pairs and different nonadjacent blocks have disjoint label names. This proves the upper bound and the claimed optimality from (1). \(\square\)

Damásdi et al. give the binomial criterion \(\binom{2k}{k}\ge W\) for a uniform per-side budget \(k\) on the single strict staircase of \(W-1\) steps. At \(W=64\), the single-boundary budget is four per side. Optimizing one cut leaves open how often a tick can participate at all cuts. Our proof charges a single global appearance budget. The dyadic schedule uses the familiar binary rectangle splits and reuses that schedule across blocks. For exact continuous time in the same equality model, successively finer discretizations of a fixed positive window make \(W\) arbitrarily large, so a fixed finite label count cannot suffice. [Damásdi et al., Theorem 3][damasdi]

**Exact long-horizon optimum.** For \(W=5,\ldots,8\), finite search and immediately preceding witnesses establish the load-three thresholds below. For \(W=9,\ldots,12\) the integer distance inequalities in Appendix A bound every load-four horizon by 225, 130, 145 and 84 respectively. A finite weighted certificate can improve a uniform horizon bound. For \(13\le W\le16\), load four already violates \(2^K\ge W+K\). The dyadic load is five. These arguments, the asymptotic inequality at widths 2–4 and the dyadic upper bound give the following exact values.

| Width \(W\) | Long-horizon optimum \(K\) | Finite evidence or bound |
| --- | ---: | --- |
| 2 | 2 | All-cuts lower bound and dyadic cover |
| 3, 4 | 3 | All-cuts lower bound and dyadic cover |
| 5 | 4 | Load 3 at \(N=11\), excluded at \(N=12\) |
| 6 | 4 | Load 3 at \(N=12\), excluded at \(N=13\) |
| 7 | 4 | Load 3 at \(N=13\), excluded at \(N=14\) |
| 8 | 4 | Load 3 at \(N=14\), excluded at \(N=15\) |
| 9 | 5 | Load 4 at \(N=23\), excluded at \(N=56\) |
| 10 | 5 | Load 4 at \(N=23\), excluded at \(N=41\) |
| 11 | 5 | Load 4 excluded at \(N=48\) |
| 12 | 5 | Load 4 excluded at \(N=85\) |
| 13–16 | 5 | All-cuts lower bound and dyadic cover |

The finite exclusions use the following reductions. Merge each clique into a containing width-\(W\) interval whose endpoint edge forces a cover support there. This gives one support per start without increasing vertex load. For \(W=5,\ldots,8\), an exact frontier enumerates the interiors, checks all outgoing edges before discarding a vertex, and records future loads and already covered edges. The frontier vanishes at the indicated exclusions. For \(W=9,\ldots,12\), nonnegative distance weights satisfying \(\sum_{\{i,j\}\subseteq S} w_{j-i}\le m|S|\) for each in-window support give \(N(\sum_d w_d-4m)\le\sum_d d w_d\) at load four, by counting the \(N-d\) edges at distance \(d\). The displayed bounds have positive coefficient on \(N\). Appendix A gives exact weights, normalized duals and reproduction details. Restriction to a prefix propagates infeasibility to longer horizons. The first horizons requiring load five remain open at \(W\in\{9,10,11,12\}\). In particular, the results place those thresholds in \([24,56]\) and \([24,41]\) at widths 9 and 10 respectively. For arbitrary width the general additive-one gap can remain.

## 3. Direct Dyadic and the reporting relay

### 3.1 Protocol and public boundary

**Time and registration.** A policy fixes application scope, clock, window \(W\), and quota \(q\). An authoritative unsigned 48-bit tick \(t\) and contiguous unsigned 64-bit sequence \(j\) order decisions by nondecreasing ticks, breaking ties by \(j\). A tick-\(u\) accept is live at \(t\) iff \(u>t-W\). Reconfigure before counter wrap. The theorem concerns canonical ticks. If the clock differs from physical time by at most \(\delta\) on each request, pairwise separation differs by at most \(2\delta\) after scaling by tick length. A registrar applies its admission policy, samples independently uniform seeds \(s\) and independent salts, and inserts salted commitments to those seeds in an authenticated Merkle registry. Credential issuance determines how people map to seeds. The quota principal is the enrolled seed under one scope. A compatible root change preserves seeds, derivation and the conflict index.

**Authorization.** Given an eligible root \(R\), tick \(t\), scope field \(a\), application-message field \(m\), private lane \(0\le\ell<q\) and membership opening for \(s\), compute \(\tau_i=F_s(a,\ell,L(t)_i)\) in the prime scalar field \(\mathbb F_r\). The Groth16 relation takes \((\tau_0,\ldots,\tau_{K-1},R,t,a,m)\) and checks the membership opening, ranges, label schedule and tag equations. The message is a bound public input. Scope and label encodings are injective on the declared application domain, or computationally binding where hashed. The implementation uses Poseidon for salted leaves and Merkle parents and a Poseidon key-then-tag computation. These choices require the hiding, binding and multi-user PRF assumptions stated below. The fixture fixes three private lane bits and a depth-20 tree.

**Ingress, ordering and verification.** Clients authenticate the loopback relay with a pinned self-signed TLS 1.3 certificate and send a separate 32-byte bearer credential in the authorization header. TLS protects submission. The bearer controls access to ingress, and the proof controls eligibility and lane use. Admission checks authentication, length, and an eight-slot cap before reading the application body. The private HTTPS payload is uint32 message length, raw bytes, nonce32, and an unsigned RND3 body. Messages have a 4,096 B cap, giving 4,786 B and 5,106 B maximum private bodies for the two timed direct widths. Before signing, the relay recomputes the message field from nonce and raw message and requires equality with the proof input. The sequencer reads its clock, demands an exact tick match, and signs the next position. The verifier independently checks payload binding on the signed path. It checks exact length, policy, scope, VK, live root, scalar and point canonicality, replay and duplicate state, and Groth16 before an eligible accept. Before Groth16, it enforces nonidentity and on-curve membership for \(G_1\) (cofactor one) and nonidentity, twist membership and order-\(r\) subgroup membership for \(G_2\). A correctly signed next-position rejection advances order and inserts zero rate keys. An occupied lane yields a rate conflict after valid authorization.

**Figure 1.** The confidential boundary, committed state and public projection. Private feedback includes success, failure and unavailable responses. Proof bytes and sequencing remain inside the trusted boundary. Live readers consume the committed-record interface after feed sync. Diagram prepared with generative AI assistance.

~~~mermaid
flowchart LR
    C["Client: proof for tick, lane and root"]
    subgraph T["Confidential relay and trusted local storage"]
      I["TLS 1.3 ingress: authenticate, bound queue"]
      M["Check raw message and nonce"]
      O["Authoritative tick and sequencer"]
      V["Canonical wire, BN254 subgroup and Groth16"]
      W["Atomic WAL: decision, tags and durable outbox"]
      F["Append and fsync feed, then acknowledge outbox"]
      I --> M --> O --> V --> W --> F
    end
    C -->|private HTTPS request| I
    F -.->|private accept response| C
    I -.->|private pre-order failure| C
    V -.->|private ordered rejection| C
    F --> P["Public NDJSON: publicId, coarseWindowBucket, payload"]
~~~

The opaque public ID is a fresh 256-bit value. The bucket is \(\lfloor t/W\rfloor\), and the payload is base64 of the accepted message bytes. The feed publishes precisely those three fields. It contains no relay-supplied proof, tag, exact tick, sequence, order ticket, internal receipt, reject status, or unaccepted payload. User-chosen accepted payloads can themselves disclose identity or arbitrary bytes. Trusted diagnostics, bearer credentials, private responses, WAL contents, endpoint timing and any network-side observations lie outside the public-feed view. The loopback test establishes field-level confidentiality of the private request envelope in the declared public projection. An observer can still infer information from row order, coarse buckets, publication timing and user-chosen payloads. Network traffic analysis, ingress operator access and the submitter's private receipts are outside this view.

### 3.2 Canonical transport and durable state

All integers are unsigned, big-endian and fixed width. Scalars are strictly below \(r\), and affine limbs are strictly below the distinct BN254 base-field prime. The \(G_2\) limbs are \(x.c_0,x.c_1,y.c_0,y.c_1\) in the local \(i^2=-1\) basis. \(G_1\) uses affine \(x,y\). The tag vector has \(K=1+\lceil\log_2W\rceil\) elements.

| Half-open offsets | Bytes | RND3 content |
| --- | ---: | --- |
| 0–4 | 4 | ASCII RND3 |
| 4–6 | 2 | Version 3 |
| 6–8 | 2 | Public arity \(K+4\) |
| 8–40 | 32 | Policy identifier |
| 40–72 | 32 | SHA-256 of pinned VK bytes |
| 72–104 | 32 | Registry root |
| 104–110 | 6 | Canonical tick |
| 110–142 | 32 | Scope identifier |
| 142–174 | 32 | Message field |
| \(174\)–\(174+32K\) | \(32K\) | Ordered tags |
| \(174+32K\)–\(430+32K\) | 256 | Affine Groth16 \(\pi_A,\pi_B,\pi_C\), lengths 64, 128, 64 |
| \(430+32K\)–\(438+32K\) | 8 | Order sequence |
| \(438+32K\)–\(502+32K\) | 64 | Ed25519 ticket signature |

Policy ID hashes ASCII RN3/policy with trailing NUL, mode byte (zero for direct), uint32 width, uint32 quota and the 32-byte clock ID. Hash to field appends a uint32 counter starting at zero, rejects SHA-512 output at or above the largest multiple of \(r\) below \(2^{512}\), then reduces modulo \(r\). Use ASCII RN3/scope-field plus NUL, policy ID and scope for the scope field. Use ASCII RN3/message plus NUL, nonce, uint32 message length and raw bytes for the message field. The ticket signs ASCII RN3/order plus NUL, the uint64 position and SHA-256 of the unsigned body. The proof-independent prelude is the first \(174+32K\) bytes. The internal request ID is SHA-256 of ASCII RN3/request plus NUL and this prelude. The public ID never derives from it.

**Replay and eviction.** The authorized same signed bytes at a still-retained position return the original private receipt without a second commit or publication. A fresh position for the same live accepted prelude hits duplicate detection before Groth16. Changing the proof alone changes neither that prelude nor the lane. An expired position fails the order check and an expired tick fails the unsigned ingress clock test. On advancing the durable tick to \(t\), evict accepted IDs and private receipts at \(u\le t-W\). The two-block tag index checks the exact same cutoff. Retained outbox items survive this eviction. The immutable snapshot contains live receipt and ID maps, roots, a WAL anchor and the outstanding outbox. Public-feed ID indexing and the WAL and feed files grow with history. TTL pruning runs on ordered decisions or rotation and does not run merely because wall time passes. It bounds the age of live entries, not their count at a held tick or under dense signed traffic. Deployments must set retention and access policies for the private WAL, which contains historical payloads and tags, and the public feed. Immediate signed revocation can invalidate the prior root for later sequence positions at the same tick and preserves all live keys. A configured grace root is eligible through its inclusive endpoint. Incompatible migrations require a window drain or explicit cross-version conflict enforcement. The experiment exercises same-policy revocation.

**Local commit and publication.** One local writer lease covers the WAL and append-only feed. For each accept, a length- and checksum-framed decision atomically records the tags, raw payload, bucket and new outbox ID. The relay fsyncs before applying the decision. A publication worker fsyncs the public line, then commits a separate outbox acknowledgement which consumes no canonical position. After restart it repairs an incomplete terminal frame or line and drains the outbox before serving. An item already represented by a durable row with the same ID, bucket and payload is acknowledged without a second append. WAL replay checks the frames it traverses. Checkpoint recovery checks the snapshot checksum and matching WAL anchor rather than rescanning the earlier prefix. The feed reader checks schema, base64 and duplicate IDs. Syntactically valid corruption of an acknowledged row can evade those checks. A live consumer must read through a committed-record interface after feed sync. A raw tailer on the private append path can see bytes before sync.

With distinct public IDs, eventual restart and working trusted storage, the result is **one durable row per committed outbox item under local process crashes** with a single writer. It concerns outbox identities. A new authorized prelude can publish the same logical complaint again. Private HTTP 202 acknowledges durable admission. A deferred checkpoint preserves the commit. On publication I/O failure, the relay can return 202 with an unpublished item and stops new admissions until recovery. A later coarse HTTP 400, including on replay, cannot tell a client whether an earlier attempt with a lost response committed. The result excludes remote delivery side effects, adversarial disk rollback, replicated failover and power-loss directory-entry durability.

### 3.3 Game 1: semantic soundness and extracted explanations

Set up the authoritative registry, pinned circuit and order. An adversary may enroll under admission rules, know open seeds, submit arbitrary bytes including copied third-party proofs, and schedule concurrent delivery. It cannot alter the clock, history, private state or configured parameters. Let \(R_{\rm auth}(x,w)\) be the authorization relation above. A **semantic explanation** of an accepted public statement \(x\) is any satisfying witness \(w\), interpreted by its seed and lane. Ordinary adaptive proof soundness bounds acceptance of a false statement in this real-CRS experiment, for the allowed auxiliary input. In a history of true accepted statements, fix *any* choice of satisfying witnesses. If a single seed in a scope had \(q+1\) explained accepts in one window, two witnesses would name the same lane. Their ticks have distance \(<W\), so (3) gives identical tags at a shared label. The earlier remains live at the later accept. This contradicts the transition. The implication in fact holds for any \(q+1\) statements each admitting an explanation with that seed. Accidental field collisions can reject lawful requests. Deterministic equal tags still catch true conflicts. If fewer than \(q\) same-seed lanes are occupied and independent tags do not collide, a free authorized lane succeeds.

An **adaptive extracted-explanation** game additionally requires the challenger to obtain a witness for each newly accepted statement in the actual execution and bind its opening to an actual registry entry. This stronger claim assumes a transcript-compatible adaptive knowledge extractor under the real CRS and the stated third-party proof supply and Merkle binding for extracted openings. A previously certified identical public statement may reuse its known explanation. Ordinary soundness establishes truth of the relation and the semantic quota. It does not recover a presenter or certify experimental keys. The privacy hybrids below use no extraction on simulated proofs.

### 3.4 Games 2 and 3: observers, leakage and simulation

**Interface.** Enroll publishes admissions, immutable leaf positions and named root versions. Protected seed openings go to their holders. Corrupt returns the genuine opening and path information only for open credentials. Protected owners remain undisclosed throughout and after the game. The public control schedule supplies root versions, activation positions and any grace periods. Honest submissions select an eligible protected handle and lane through the challenger. The adversary may supply arbitrary malicious bodies, nonce and message, including literal or reference replays and modifications of any proof received. It starts with no extra protected proof or opening source. A literal replay copies the exact bytes. Two re-proved bodies can have identical preludes without literal equality. An old signed-position replay is a private receipt lookup while live and fails after expiry. All ordered fresh attempts, even authenticated failures, consume their positions.

**Game 2 (accepted only).** The adversary supplies two protected owner/lane assignments for the same complete public schedule of lawful accepts. Application metadata, enrollment and eligibility schedules, published positions and gaps, and any public control actions agree. The challenge phase exposes only accepted publications and no active queries, failed alternatives or early bodies. For example, enroll \(A,B\) under one root, schedule consecutive accept positions at ticks \(0,W\), and compare owner pairs \((A,A)\) and \((A,B)\) with lane 0 fixed and the same messages and nonces. The first use has expired by the second tick. All distinct accepted tag coordinates are distinct input classes under both schedules. The proof-bearing accepted-only projection can expose tags of committed requests. The relay's public feed further projects to opaque IDs, coarse buckets and payloads, with the same matched-metadata requirement. Transport and private delivery stay outside the experiment.

**Game 3 (active prefix leakage).** Use a fixed analytical wrapper. PublishAccepted releases the accepted canonical body, public position, metadata and proof-independent accepted ID. PublishRejected releases a public ordered position (or a pre-order marker), coarse rejection and public metadata. For honest rejected attempts it includes the proof-bearing body. For a malicious submission the adversary already knows its supplied bytes and receives the coarse result and position or marker. The wrapper keeps authorization signatures, network/signer data, exact wall time and fine diagnostics inside. This analytical wrapper has a broader view than the relay feed.

At each prefix, \(\mathcal L_{\mathrm{act}}\) records public control, registry version references, application metadata, visible positions and gaps, outcomes and accepted IDs. It includes the literal-body and prelude-equivalence relations and a coordinate partition by equality of field tags in every visible parseable vector, including rejected ones and parseable attacker bytes. Connect attempts whenever any two coordinates agree and retain the attempt graph's connected components. Position-level classes matter when attempts have several different incident labels. For honest-generated coordinates, the ideal input is the structural partition by protected function input, with one class per tuple of protected credential handle, scope, lane and label. The paired driver compares exogenous public metadata and the extension of this partition before each fresh protected operation. Ineligible options or unequal extensions end with a common inadmissibility marker. The ideal experiment computes full leakage, including attacker cross-equalities, from its rendering. Neither future malicious literals nor verdicts constrain an earlier draw.

**Online simulator.** Class names are earliest honest coordinates. \(\mathsf{RootRef}\) is the public version number, not a supplied numeric digest. The simulator maps each version to the root it renders. Epoch positions in replay references resolve in its public body table.

~~~text
State: simulated CRS and trapdoor, version-to-root map, class-to-tag map,
       live decisions and rate keys, previous public bodies
Enroll: commit to zero for a protected slot, keep open slots genuine
Control: render authorized snapshots and advance the ordered state
Open corruption: return the original opening and the rendered public path
Protected submit: use the given RootRef and the structural class extension
                  for each new class draw a uniform unused field element
                  reuse the stored value at every other honest coordinate
                  simulate a proof for this exact public vector
Adversarial submit: take the literal bytes or copy the referenced public body
All submits: apply the actual replay, clock, verification and index rules
             emit the declared publication and feedback
             derive the graph, equivalences and IDs from rendered bytes
~~~

**Privacy theorem.** Assume authenticated deterministic registry update and binding Merkle paths, adaptive salted hiding for protected leaves even with the auxiliary output of the hiding reduction using the original keys, and a multi-user domain-separated PRF with independent seed keys and uniform scalar output in the random-function experiment. Assume authenticated honest Groth16 parameters with adaptive multi-theorem ZK and trapdoor simulation, canonical encoding, binding of the authenticated scope, message and packet digests, and ideal trusted order and confidential ingress in the specified games. With at most \(Q\) honest tag-bearing calls of width \(K\), one-world real/ideal advantage is at most
\[
\varepsilon =
\operatorname{Adv}^{\mathrm{zk}}+
\operatorname{Adv}^{\mathrm{hide}}+
\operatorname{Adv}^{\mathrm{prf}}+
\frac{(QK)(QK-1)}{2r}.
\]
The three advantages are for reductions running the full adaptive wrapper with the respective oracle. The two-world gap in either game is at most \(\min(1,\varepsilon_0+\varepsilon_1)\), or \(\min(1,2\varepsilon)\) for common upper bounds. The capped bound is vacuous if there are too many classes to sample without replacement.

**Proof.** \(H_0\) is real. In \(H_1\) simulate honest proofs before changing any statement. With independent Groth16 prover randomness the first two exponents \(a,b\) are independently uniform. Verification forces the third exponent \((ab-\alpha\beta-\sum_i x_iL_i)/\delta\), where \(L_i\) is the public QAP linear combination at the trapdoors and \(\delta\ne0\). The simulator knows that exponent for arbitrary \(x\). Both generation methods reject identity proof points and resample locally with constant expected cost. The adversary's bytes go through the verifier on the exposed CRS in every hybrid. \(H_2\) switches protected leaves to independently salted zero commitments and reconstructs all public version roots. The hiding reduction can compute the tags with the real seed keys and need not open a switched leaf. \(H_3\) replaces the independent protected PRFs by independent lazy uniform functions. Open credentials and chosen attacker literals stay unmodified. Accidental equality of independently sampled seed keys is covered by the multi-user PRF experiment. Every distinct honest input class now receives one independent uniform field element. \(H_4\) samples those elements without replacement and runs the simulator above. At the \(j\)-th new class the conditional chance of an honest-class collision is at most \((j-1)/r\). A union bound over \(QK\) classes gives the last term. Matches involving adversary-chosen values are computed verbatim in both hybrids, including deliberate copies. Renderer outputs, private index transitions and the next adversarial choices agree up to the coupling event. Both paired worlds have the same online ideal rendering on every admissible prefix. For Game 2 its honest partition is discrete, by the distance bound for lawful same-lane accepts. Unexpected collision-induced failure of a planned accept is covered by the same coupling. \(\square\)

**Bridge and retry disclosure.** With one seed and lane, accept at 0, reject a valid same-lane attempt at 1, and accept again at \(W\). The labels give edges \(0\leftrightarrow1\) and \(1\leftrightarrow W\) and no direct endpoint edge. The middle attempt inserts no state. A different seed at \(W\) destroys the second edge except for a random match, and changes the active leakage even when statuses agree. For a same-tick race of two devices and \(m\ge2\) free lanes, independent uniform choices collide with probability \(1/m\). The earlier wins, and the loser needs another proof for a new lane or tick. A static disjoint lane allocation avoids the race and can strand otherwise free lanes. Publishing the failed candidate exposes a same-lane equality event, with at most \(K^2/r\) ideal false matches for distinct lanes by a union bound. Confidential rejection removes this edge from the public view. Timing and sequence gaps must be matched or kept private.

**Figure 2.** Attempt-level linkage in the active wrapper. The two edges come from distinct tag coordinates. With confidential rejection only the endpoints are public. Diagram prepared with generative AI assistance.

~~~mermaid
flowchart LR
    A["Tick 0: accept"] ---|shared tag a| B["Tick 1: reject"]
    B ---|shared tag b| C["Tick W: accept"]
~~~

## 4. Communication separation in a bounded pairing model

A recurring Type-III clock table with radix \(B=\lceil W^{1/d}\rceil\) and depth \(d\) uses \(3B\) public powers and \(2d\) uploaded \(G_1\) points. Depth one uses \(3W\) powers. The construction aligns same-block points or the relevant pair at the first different offset digit. With eager normalization it computes at most \(1+d\lceil\log_2B\rceil\) pairing-derived keys. Appendix B gives the construction and the skew-subspace proof. Its lower bound is on dimensions and pairings in a linear model with fixed public second-source directions, pure comparison subspaces and explicit target uploads. This does not extend the local-cover theorem to arbitrary algebraic comparisons or imply a universal clock-table bound. At \(W=65{,}536\), observed v3 Direct Dyadic uses 1,046 B signed. A projected radix-depth-two v3 packet uses 1,014 B including the 32 B table pin and 72 B ticket. Saving 32 B against 64,832 B incremental table and VK setup first wins at 2,027 submissions per setup recipient. This projection uses the v2 radix-2 body of 907 B and canonical VK accounting. Archived v2 normalization alone had a 650.15 ms median. The v4 comparison evaluates the direct and aligned relay paths.

## 5. Evaluation

### 5.1 Matched long-lived relay trials

The host was an AMD Ryzen 7 H 255 with Radeon 780M Graphics, 16 logical CPUs and Node v22.23.2 on Windows. Two counterbalanced rounds run Direct Dyadic and an aligned RLN-style wrapper at each of \(W=64\) and \(65{,}536\). Each trial has one continuous store, one public feed, up to eight outstanding HTTPS requests per batch and one private sequencer. A checkpoint is attempted every 128 ordered decisions. The \(q=8\) depth-20 registry has 1,048,576 synthetic leaves. The benchmark exercises 64 active credentials, with a removal snapshot for 63 surviving members. Both schemes use the same actors, tick waves, raw messages, nonces and arrival schedules with scheme-specific proofs. A trusted experiment clock advances between waves, and one signed immediate revocation changes the live root per history. HTTPS probes of the revoked root are part of the workload.

Each profile freezes 2,356 distinct proof statements. A timed history uses 2,355, reserving a fresh statement for the separate recovery trial. The accepted statements in each history are unique. Replicates reuse the same frozen statement pool across independent stores. Groth16 calls count each actual eligible verification, including some rejects, and need not equal the number of distinct statements. The aggregate is **22,136 timed HTTPS requests and 19,000 real Groth16 verifications** across eight histories. The loopback client timer runs through the durable feed append and outbox acknowledgement for accepts, and through private response for rejects. Wall-clock throughput includes wave control. Client proof preparation, which uses real witnesses and uncontributed development proving keys, is outside timed requests. Some proof pools were generated with a checked native adapter. Every timed verification uses snarkjs.

**Table 2.** Requests, decisions and latency by continuous history. R1 and R2 use independent stores and repeat the same frozen proof pool. Each trial uses 2,355 planned inputs and has up to 8 outstanding requests. Its 2,375 Groth16 calls include 24 invalid-proof calls. The experiment clock separates seasons by \(3W\) ticks without waiting through wall-clock gaps. Latencies are nearest-rank percentiles from the frozen samples.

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

**Table 3.** Request rate and per-run latency summaries. Dispersion is sample standard deviation across the two runs for each profile. Two replicates and one shared local host limit causal comparisons even with counterbalancing. Appendix C reports attempted request composition and pooled service components.

| Profile | Requests/s mean ± SD | E2E P50 mean ± SD ms | P95 mean ± SD ms | P99 mean ± SD ms |
| --- | ---: | ---: | ---: | ---: |
| Direct Dyadic 64 | 36.05 ± 0.85 | 111.17 ± 4.29 | 259.58 ± 7.20 | 273.95 ± 3.44 |
| Aligned RLN 64 | 37.97 ± 0.61 | 108.44 ± 2.64 | 244.14 ± 4.39 | 258.89 ± 3.56 |
| Direct Dyadic 65,536 | 35.57 ± 1.28 | 114.29 ± 2.61 | 260.56 ± 8.98 | 287.28 ± 19.88 |
| Aligned RLN 65,536 | 36.81 ± 0.53 | 113.58 ± 3.18 | 251.35 ± 2.36 | 266.81 ± 4.30 |

**State and admission pressure.** The relay reaches 4,420 peak live tags and 347 peak live receipts at direct \(W=65{,}536\). The store prunes old live IDs and receipts as the authoritative tick advances. Snapshots and RSS are sampled, and WAL and feed bytes include the full trace. In each separate pressure probe, eight incomplete uploads held all slots. All four excess requests received HTTP 503 before an order signature, proof check or commit. Pressure probes are outside the 22,136 timed requests.

**Table 4.** Storage, RSS and admission pressure for each continuous history. The snapshot peak is sampled at wave boundaries.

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

### 5.2 Boundary, retry, disclosure and crash tests

**Boundary and retick.** In the frozen long-lived fixture, aligned admission accepts 32 cross-boundary attempts that Direct Dyadic rejects. Both evaluate the same 31 reticked proofs on fresh lanes. Under aligned admission the same application content can therefore be accepted again through a distinct prelude. The paired workload deliberately sends the attempts even when an application would suppress a retry after observing its first acceptance. Separately, the archived two-burst fixture at ticks 63 and 64 with \(q=8\) returned 8/16 direct and 16/16 aligned, with full rolling FIFO agreement for direct. In the v4 live retick case, a same-lane conflict at 64 is followed by a stale proof at 65 rejected before signing. A new proof for the same raw message and nonce takes **1665.59 ms** online, and only the correctly reticked submission is published. This single live proving measurement is separate from the timed per-packet client latency.

**Mixed conformance.** The lane-aware oracle gives **285/285** request-level matches, with two mid-history reopens. Its 204 accepts are exactly the expected 204 feed rows. The feed schema, opaque IDs and a search over **2,994** candidate encodings detect zero relay-originated private tag strings and zero unintended payloads in this fixture. This establishes field-level confidentiality of the tested public projection under the declared observer model. The check excludes network traffic analysis and the submitter's private receipts. Row order, publication timing, coarse buckets and chosen payloads can still convey information. The capacity-only FIFO finds zero quota violations and would allow 24 same-lane failures with another lane available. The test also exercises independent twist subgroup rejection, raw message/nonce mismatch, bad version and invalid proofs, stale requests, immediate same-tick revocation at tick 255, retained member eligibility, TTL at the exact cutoff, immutable inspection, and checkpoint failure with one committed feed record.

**Table 5.** Short crash cases. Recovery timings are read from the same frozen conformance run as the outcomes. A reboot after a synced feed write detects the existing row and acknowledges the outbox without appending it again.

| Interruption | Feed rows before | Pending outbox at startup | Pushed / deduplicated | Reopen ms | Drain ms | Replayed | Truncated B | Feed rows after retry |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| partial | 0 | 0 | 0 / 0 | 11.31 | 0.08 | 0 | 12 | 1 |
| synced | 0 | 1 | 1 / 0 | 4.51 | 4.74 | 1 | 0 | 1 |
| afterFeedSync | 1 | 1 | 0 / 1 | 6.60 | 4.63 | 1 | 0 | 1 |

**Table 6.** Accept-heavy recovery from the same durable history with and without a checkpoint. The additional genuine accept was fsynced before its feed row. Full and checkpointed reopens each deliver it once, preserving 2,064 accepted records. The recorded reopens exclude spawning Node and initializing its curve engine.

| Separate accept-heavy recovery | Accepted recovered | WAL frames replayed | Store + feed reopen ms | Outbox drain ms |
| --- | ---: | ---: | ---: | ---: |
| full | 2,064 | 4,720 | 100.36 | 5.65 |
| checkpoint | 2,064 | 104 | 20.04 | 7.90 |

### 5.3 Archived admission microbenchmark

The earlier v3 experiment measures one in-flight signed packet at a local API through durable decision commit, without HTTPS, publication or live proof generation. Twelve profiles each make 10,000 commits by repeating 625 independent histories of 16 requests from two active credentials. Each of six proof-bearing profiles reuses 16 proof statements across its histories, with 10,000 genuine Groth16 calls per profile. This gives 120,000 commits and 60,000 verification calls under development keys, not 120,000 unique statements or a long-lived workload. It measures direct widths 64, 1,024 and 65,536, aligned widths 64 and 65,536, explicit width 64, and the plaintext FIFO and stateful re-issuance models at all three widths. The repeated-history v3 direct \(W=65{,}536\) profile used 1,046 B signed and reached 37.8 requests/s (24.89 / 37.38 / 62.21 ms P50/P95/P99). These local timings neither price the v4 feed nor isolate scheme effects on a non-isolated host.

## 6. Direct comparisons and limitations

| System | Window semantics | Pre-generable / offline work | Observer privacy boundary | Trust / setup | Packet or rate material | Evaluated workload |
| --- | --- | --- | --- | --- | --- | --- |
| Direct Dyadic | Exact \((t-W,t]\) per seed | Independent given tick, lane and root | Public payload-only feed with confidential ingress, with proof-bearing Game 2 or equality-leaking Game 3 as specified | Registrar, ordered time, Groth16 CRS and local trusted storage, with no extra clock table | \(K=1+\lceil\log_2 W\rceil\) field tags, \(502+32K\) B signed internally | v4 TLS relay at 64 and 65,536, plus v3 signed local benchmark |
| TrollThrottle [TT] | Period budgets with indexed uses in fixed time periods | Prepare DAA authorization for a known period, slot and comment | Anonymous comments with a public ledger and basename-scoped linkability | DAA issuer and service admission, public ledger for cross-site accountability | DAA comment authorization and one scoped pseudonym per use, plus ledger data | Reddit integration and traffic-trace evaluation, outside our relay workload |
| Scrappy [SC] | Verifier-defined time-window basename and repeat detection | The verifier supplies the window and request context before the client prepares a request-specific proof | Hardware-backed anonymous rate proofs with comparison leakage in the same basename | Hardware-backed DAA enrollment and verifier policy, with eligibility and trusted-device assumptions | Scope-specific DAA proof and linkability pseudonym, with implementation-dependent bytes | Published NDSS web rate-accounting evaluation, outside our relay workload |
| Aligned RLN [RLN] | \(q\) uses per aligned epoch, allowing a \(2q\) boundary burst | Independent given epoch, lane and root | Epoch-scoped duplicate linkability and anonymous membership | Epoch policy and registry with proof setup and optional slashing machinery | One field tag in our wrapper, 534 B signed | Matched v4 TLS at 64 and 65,536, plus v3 admission and burst comparison |
| Post-Quantum Privacy Pass §5 [PQ] | Aligned counters in the original example. Rolling adaptation retains latest \(q\) ticks | Replacement depends on the committed predecessor | Hidden state in the cited design. The trusted issuer sees stable actor in our HMAC model | Issuer and atomic fork suppression, plus anonymous issuance costs in deployment | State token plus proof/issuance transcript. The v3 HMAC model uses 235 B signed | v3 repeated-history causal/dependency model |
| Explicit sliding nullifiers | Exact, with a tag for every eligible window endpoint | Independent given tick, lane and root | Same conditional accepted-only boundary with \(W\) public field tags | Membership proof and trusted ordered state | \(W\) fields, \(502+32W\) B signed, or 2,550 B at 64 | v3 signed admission at 64 |
| Plaintext exact FIFO | Exact per plaintext actor, with a lane-aware variant for attempt matching | Plaintext authenticated requests can be prepared ahead | Verifier learns a stable actor and recent uses | Trusted actor admission and authoritative order | No anonymous tags. 146 B signed in v3 model | v4 lane-aware and capacity-only semantic oracles, plus v3 signed model |

Period- and basename-based anonymous accountability in TrollThrottle and Scrappy is prior work. The distinction here is an exact distance predicate for pre-generable public equality tags and its global local-cover bound. RLN and Semaphore provide scoped membership and uniqueness machinery. Post-Quantum Privacy Pass uses stateful replacement. The HMAC model measures the predecessor dependency of its rolling adaptation. Fixed-context anonymous rate-limited and counting tokens offer issuance or redemption privacy with different policy and trust assumptions. [TrollThrottle][tt] · [Scrappy][sc] · [RLN specification][rln] · [Semaphore circuits][semaphore] · [Post-Quantum Privacy Pass][pqpass] · [Anonymous Counting Tokens][act]

**Limits.** TLS measures an authenticated confidential ingress, with a pinned loopback certificate and an experiment clock. Real-time scheduling and wide-area traffic can expose information through timing, size and endpoint identity. The measured transport is local. Internet anonymity and wide-area latency require separate evaluation. Public-content leakage remains with the chosen application payload. The observer games condition on the metadata disclosed by their respective interfaces. The prototype trusts one writer, local storage, the registrar and the sequencer. Deployment needs credential and TLS key provisioning, transport-level connection and handshake limits, an authoritative clock discovery and retry contract, and a committed-record publication interface with log-retention and access rules. Disk rollback, replication, real-time clock synchronization and post-corruption forward privacy are outside the claims. The measured authorization keys are uncontributed Phase 2 development keys. Production requires verified ceremony provenance and the stated concrete PRF, hiding, subgroup and authentication assumptions. The hash inventory is package-local and uses explicit pins for build inputs. The general dynamic cell-probe complexity of exact FIFO membership remains open here.

**Privacy relevance of the synthetic trace.** The trace tests effects that matter in a real abuse-reporting relay: crossing a quota boundary, retrying at another tick, and recovering an accepted report without publishing an extra copy. Synthetic inputs isolate these effects while avoiding live reporter data. The tests do not establish deployment-scale latency, network anonymity or benefits for a particular community.

## 7. Conclusion

A global incidence bound and exact finite certificates determine the long-horizon local-cover optimum for widths 2 through 16. Direct Dyadic realizes the construction with an ordered check of proof-bound lanes. Concurrent conflicts are safely rejected but can require costly reticking. The payload-only feed and durable outbox exercise a concrete accepted-only boundary under mixed traffic and process interruption. The broader analytical interface accounts for active linkage when tag-bearing rejects are released.

## Ethical Considerations

We did not submit this work to an institutional review board (IRB) or external ethics committee because all experiments run locally on synthetic identities, synthetic messages, and ephemeral development keys, involving no human participants, no real-world user data, and no live network deployment. The tests used loopback networking and uncontributed Groth16 development keys.

The reporting relay is an illustrative abuse-prevention use case. Its exact quota is per enrolled seed and depends on the admission policy and trusted clock. Rate limiting alone cannot determine the truth of a report, prevent coordinated use of many credentials or avert harmful moderation. Identifying payloads and traffic metadata can still expose reporters. Designs for real deployments should account for those risks and the cost of incorrect rejection before making claims about particular communities.

## Open Science

The companion artifact contains the relay and benchmark code, frozen proof pools and v4 HTTPS and conformance measurements, archived v2 pairing and v3 admission results, exact cover certificates and their standalone checker, wire vectors, and the manuscript and consistency checker. The package uses relative paths and includes checksums and pinned development inputs for replay.

All code, circuits, proofs, test harnesses, and benchmark artifacts described in this paper will be publicly released under a permissive open-source license upon acceptance, with nothing withheld.

For anonymous peer review, the complete, self-contained artifact package is prepared for submission alongside the paper through the PoPETs anonymous review portal. The package is scrubbed of identifying metadata and includes pinned SHA-256 digests and offline reproduction scripts. PoPETs conducts artifact evaluation separately after acceptance.

| Frozen v4 input | SHA-256 |
| --- | --- |
| long-lived-results.json | 933070565674634d10b572ea428efb7733a1c15abc8ef0f506f9a1d2f0ba3e93 |
| relay-v4-results.json | f4836aaf0447d3aafa280e85bd93af4d3dca2ac611d09ebdafb7decae8f9a185 |

From the artifact root, with the pinned dependencies available locally:

~~~text
python -B v4-pets-accept/paper/verify_v4_paper.py
python -B v3-pets-final/theory-and-paper/verify_covers_standalone.py
~~~

From the v4 system directory, run the following in a scratch copy to replay the tests:

~~~text
node test/test_relay_v4.mjs
node bench/run_long_lived_eval.mjs
~~~

## AI Use

OpenAI ChatGPT and Codex were used to help draft and revise prose and proofs, develop verification and artifact scripts, typeset the paper, check statements against code and frozen data, and prepare feedback during pre-submission review. Figures 1 and 2 were rendered from protocol descriptions with generative AI assistance, as indicated in their captions. Benchmark results come from the recorded executable tests. Integer cover checks are reproducible with the standalone verifier. The human authors retain responsibility for the accuracy, originality and integrity of the paper, the research and the submitted artifacts, including AI-assisted material.

## Appendix A. Verifying the finite results

For \(N\ge W\), the edge from \(i\) to \(i+W-1\) forces at least one support with these two endpoints. Choose one per start. Every other support lies in some length-\(W\) interval whose start is in \([0,N-W]\). Union that support into the corresponding chosen support. If more than one label has the same extremes, their union stays in the interval as well. For any vertex, assigning its original supports to intervals and merging can only decrease the resulting number of supports. Thus every cover has a normalized form with exactly one support per start and arbitrary interior subset. This justifies checking every one of \(2^{W-2}(N-W+1)\) normalized supports.

**Frontier and primal checks.** Seed a frontier with the two mandatory endpoint appearances for each start. At the next start, enumerate every interior subset, rejecting any choice exceeding the remaining vertex budgets. Each outgoing edge of the current vertex must be covered at this step because no future start can include that vertex. Drop that vertex's budget and outgoing edges and retain the residual covered-edge mask. The pair of remaining loads and mask completely determines extension feasibility. When mandatory starts finish, check the remaining edges without adding supports. An empty frontier rules out a cover. The checker explicitly tests load two at \(N=W+3\) and load three at \(N=W+7\) for \(W=5,6,7,8\). Direct checks of saved witnesses at the immediately preceding horizons establish the exact thresholds. The exhaustive frontier supplies these integer exclusions. The finite linear relaxation probe at those thresholds yielded no separating weights.

**Uniform certificates.** For a multiplier \(m>0\) and nonnegative integer weights \(w_d\) at distances \(d\), check \(\sum_{i<j,\ i,j\in S}w_{j-i}\le m|S|\) on every subset of a length-\(W\) interval. Sum over supports and use nonnegative weights and edge coverage. At load four, this gives
\[
   N\left(\sum_{d=1}^{W-1}w_d-4m\right)
   \le \sum_{d=1}^{W-1}d w_d.
\]
All weights omitted from the table are zero.

| \(W\) | \(m\) | Nonzero distance \(\mapsto\) weight | Maximum \(N\) allowed by certificate |
| ---: | ---: | --- | ---: |
| 9 | 8 | \(4\mapsto4,\ 5\mapsto4,\ 6\mapsto2,\ 7\mapsto7,\ 8\mapsto16\) | 225 |
| 10 | 4 | \(4\mapsto2,\ 6\mapsto3,\ 8\mapsto4,\ 9\mapsto8\) | 130 |
| 11 | 4 | \(5\mapsto2,\ 6\mapsto2,\ 7\mapsto1,\ 9\mapsto4,\ 10\mapsto8\) | 145 |
| 12 | 2 | \(6\mapsto2,\ 9\mapsto2,\ 10\mapsto1,\ 11\mapsto4\) | 84 |

**Finite duals.** Give each edge \(e\) nonnegative integer value \(a_e\), each vertex \(v\) nonnegative integer price \(l_v\), and each start \(i\) signed integer credit \(c_i\). Check
\[
 \sum_{e\subseteq S}a_e\le\sum_{v\in S}l_v+c_i
 \quad\text{for every normalized }S\text{ at }i,
 \qquad
 \sum_e a_e>K\sum_v l_v+\sum_i c_i.
\]

A load-\(K\) normalized cover pays one signed credit per start and at most \(K\) times each nonnegative vertex price. Summing the checked support inequalities contradicts its coverage of all nonnegative edge values. The integer gap and support counts for every bundled finite dual are:

| Width | Horizon | Load excluded | Normalized supports | Integer gap |
| --- | --- | --- | --- | --- |
| 9 | 56 | 4 | 6,144 | 319,054 |
| 9 | 72 | 4 | 8,192 | 42,424,039 |
| 10 | 41 | 4 | 8,192 | 10,353,096 |
| 10 | 47 | 4 | 9,728 | 66,915,169 |
| 10 | 60 | 4 | 13,056 | 139,701,467 |
| 11 | 48 | 4 | 19,456 | 161,116,443 |

The 155-line standard-library Python checker uses exact integers, checks every legal normalized column, enforces unique edge keys, and independently checks the stored primal and frontier cases. The checker and its coefficient JSON are supplemental artifacts. From the bundled theory-and-paper directory:

~~~text
python -B verify_covers_standalone.py
~~~

The uniform table alone can be checked by enumerating every subset of \(\{0,\ldots,W-1\}\) and comparing its weighted pair sum to \(m|S|\). The certified ceilings follow by integer division of \(\sum_d d w_d\) by \(\sum_d w_d-4m>0\). This part of the conclusion requires only the weights printed above.

## Appendix B. Scoped Type-III construction and authorization

Let \(e:G_1\times G_2\to G_T\) be a prime-order Type-III pairing. Sample and erase nonzero \(\alpha\), publishing authenticated \(G_i=[\alpha^i]g_1\) for \(0\le i<2B\) and \(H_j=[\alpha^j]g_2\) for \(0\le j<B\). Setup requires power consistency, authentication and erasure. Write an offset using \(d\) radix-\(B\) digits. For digit \(a_m\) and preceding prefix \(h_m\) in block \(b\), upload \(x_{b+1,m,h_m}G_{a_m}\) and \(x_{b,m,h_m}G_{B+a_m}\). Nonzero rate exponents are derived from the credential and lane, scoped by policy, boundary, depth and full prefix. Within a block, pairing the first outbound point with \(H_{B-1-a_0}\) gives degree \(B-1\). Across blocks at the first differing digit, let the earlier digit be \(a>b'\). At a binary cut \(a\ge c>b'\), pair the outbound point with \(H_{B+c-1-a}\) and the inbound point with \(H_{c-1-b'}\). The shifts lie in the table and yield degree \(B+c-1\). The shared prefix ensures equal rate exponents for one seed and lane. No such cut matches when the earlier offset is at most the later offset. Namespace keys by block or boundary, level, prefix and cut. A binary path within each radix digit yields the stated eager count. Comparing only on demand takes two pairing terms per candidate and can scan the live window.

**Bounded resource theorem.** In the linear model let \(c\) be the number of uploaded \(G_1\) points, \(c_T\) the number of \(G_T\) uploads and \(d_2\) the dimension of the fixed public \(G_2\) coefficient space, including the generator. Remove public biases and assume symbolic coefficient access and pure-space intersection as the conflict predicate. Write \(A_i,B_i\) for the spaces of pure outbound and inbound coefficients available for offset \(i\). Their direct sum lives in a single request's space, so \(D=\max_i(\dim A_i+\dim B_i)\le cd_2+c_T\), and \(D\le V+c_T\) if the eager extractor returns at most \(V\) pairings. The required staircase gives \(A_i\cap B_i=0\) and \(A_i\cap B_j\ne0\) for \(i>j\). Over an infinite field extension, a generic projection to dimension \(D\) is injective on each \(A_i+B_i\) and preserves one nonzero intersection witness per required pair. Take exterior products \(a_i,b_i\) of the projected bases. Then \(a_i\wedge b_i\ne0\), and \(a_i\wedge b_j=0\) for \(i>j\). In any proposed dependence of the \(a_i\), wedging with \(b_j\) for the smallest nonzero index leaves one nonzero term. Thus \(W\le2^D\), which gives \(\min(V+c_T,cd_2+c_T)\ge\lceil\log_2W\rceil\) in the eager model. The on-demand model retains the source-space bound alone. The classical skew Bollobás wedge argument is attributed to standard exterior-algebra methods. The construction's \(\Theta(W^{1/d})\) table is tight within the common radix subclass because \(B^d\ge W\) and that subclass provisions \(\Theta(B)\) powers. [Babai and Frankl][babaifrankl] · [Wu et al.][wu]

For depth two, the four uploaded rate points are \(P_j=x_jB_j\), where the public bases \(B_j\) come from the clock digits. The prover samples independent masks \(v_j\), publishes a commitment \(C\) to the salted opening \((s,\ell,v_1,\ldots,v_4)\) and the point \(R=\sum_j v_jB_j\), then derives nonzero \(e\) by hashing the canonical prelude containing those values and all \(P_j\). Groth16 checks membership, the tick/lane/digit constraints, the opening, and \(z_j=v_j+e^j x_j\). The verifier separately checks \(\sum_j z_jB_j=R+\sum_j e^j P_j\). Extracting the circuit witness gives a polynomial residual with group coefficients, \((\sum_j v_j B_j-R)+\sum_j e^j(x_jB_j-P_j)\). Formal logs in the prime-order group give degree at most four and a nonzero polynomial whenever the extracted rate tuple or mask sum disagrees.

One route uses an online-extractable commitment functionality with a logged opening before the first Fiat–Shamir query and a matching circuit relation. The fixed Poseidon circuit implements a separate concrete binding relation. For it, a five-way fork in the Fiat–Shamir random oracle retains the setup, adversary state, prelude and prefix before the first selected query, with independent suffix answers and a transcript-preserving extractor per branch. Guesses include the virtual query for an unqueried final prelude. Five successful continuations with distinct challenges give a binding collision if the openings differ and five roots of the fixed nonzero residual if they agree. If \(\eta\) is extracted bad-acceptance probability and \(Q_F\) bounds distinct oracle queries, the event of five selected successful branches has probability at least \((\eta/(Q_F+1))^5\) by Jensen, and ten pairs cost at most \(10/(r-1)\) for repeated challenges. The resulting phase-2 bound is
\[
 \epsilon\le
 \epsilon_{\rm KE}+(Q_F+1)\big(\epsilon_{\rm bind}+10/(r-1)\big)^{1/5},
\]
capped at one. The reduction has a fifth-root loss and requires the specified transcript-preserving knowledge extractor. The generic coefficient proof assumes a CRS source span with independent trapdoors and excludes auxiliary unknown-witness or simulated proofs from that span. Ceremony transcripts, shared setup information and third-party proof handles must be covered to transfer the argument to a wider CRS view. The development keys supply performance data. For \(2d\) points the residual has degree \(2d\) and the corresponding fork argument requires \(2d+1\) continuations and the matching extraction contract. [Groth][groth] · [Bellare and Neven][fork]

Pairing privacy is a conditional projected Type-III generic-group and programmable-oracle argument. The relevant leakage in that projection is the kernel of the public source and target coefficient maps, including wrong shifts and arbitrary public linear combinations. After the hiding and PRF hybrids, equal-boundary exponents in an accepted-only stream can recur across a lawful adjacent boundary with a common prefix. At each such prefix the left digit \(a\le b'\), so the attainable target degrees \([a,a+B-1]\) and \([B+b',2B+b'-1]\) are disjoint. This preserves the formal kernel under lawful owner changes. In the projected clock/rate span, unequal formal expressions of degree at most \(3B-1\) accidentally agree with probability at most \(\binom{H}{2}(3B-1)/(r-1)\) for \(H\) compared handles, plus any generic encoding-guess term. Hiding the aggregate transcript uses simulated proofs first, fresh masks and salted programmable commitment and Fiat–Shamir oracles. Binding alone gives no hiding of the concrete commitment alongside \(P_j,R,e,z\). Including the proof/CRS handles in a generic group interface requires justifying their source spans and charging their additional collisions. These results concern the projected view and the specified oracle models. [Boneh, Boyen and Goh][bbg]

**Transport projection.** The archived radix-two profile uses a 907 B v2 application body. Replacing the common 171 B metadata with the v3 174 B header, adding an explicit 32 B pairing table pin and the 72 B ticket gives 1,014 B projected. The measured direct body is 974 B, or 1,046 B signed. The canonical VK point budget is \(512+64n\) B for arity \(n\). The clock table is 65,536 B and the VK change is \(1{,}152-1{,}856\) B. The net 64,832 B setup is amortized at \(1+\lfloor64{,}832/32\rfloor=2{,}027\) submissions for one recipient. This is a byte comparison, with proving-key distribution and framing excluded. Archived v2 radix-two medians are 15.02 ms for Groth16, 11.29 ms for decoding, 39.07 ms for the external aggregate check and 650.15 ms for normalization. There is no measured v3 or v4 pairing relay latency in this comparison.

## Appendix C. Additional frozen v4 results

**Table C.1.** HTTPS attempt types per trial. The one signed rotation uses a private control path.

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

**Table C.2.** Pooled latency for each stage over the two runs per profile. Fresh handshakes exclude keep-alive reuse. A malicious proof-point failure contributes to request latency and has no completed subgroup-stage sample. Stage medians do not add to the E2E median.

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

**Table C.3.** Request outcomes in the mixed conformance fixture, with the independent root rotation excluded from the request denominator.

| Outcome | Requests |
| --- | --- |
| ACCEPTED | 204 |
| RATE_CONFLICT | 24 |
| DUPLICATE_REQUEST | 12 |
| MESSAGE_BINDING | 16 |
| INVALID_G2_SUBGROUP | 4 |
| INVALID_GROTH16 | 4 |
| INVALID_VERSION | 4 |
| TICK_MISMATCH | 8 |
| ROOT_NOT_LIVE | 9 |

**Table C.4.** The two same-history reopens in mixed conformance.

| Mixed-history reopen | Frames replayed | Store + feed reopen ms | Outbox drain ms | Truncated B |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 6 | 9.46 | 0.06 | 0 |
| 2 | 4 | 11.04 | 0.03 | 0 |

**Table C.5.** Exact frozen numeric inputs in the artifact's system tree.

| Frozen numeric input | SHA-256 |
| --- | --- |
| bench/long-lived-results.json | 933070565674634d10b572ea428efb7733a1c15abc8ef0f506f9a1d2f0ba3e93 |
| test/relay-v4-results.json | f4836aaf0447d3aafa280e85bd93af4d3dca2ac611d09ebdafb7decae8f9a185 |

## Appendix D. Byte vectors and offline reproducibility

The following archived RND3 bodies are valid development proof encodings for parsing and byte-boundary checks. Each block is standard base64 with line breaks ignored. The unsigned vector excludes the sequence and ticket. To derive a signed test packet, append uint64 sequence and an Ed25519 signature over the ticket message in §3.2 under the test order key. Acceptance additionally requires the indicated VK and eligible registry root, matching payload/nonce, tick and live state. None of these development vectors is a production authorization key or a portable application credential.

**W=64.** K=7, tick 63, unsigned 654 B, signed 726 B.

~~~text
Uk5EMwADAAsfSFv6yUfXrtE4LrZHtivpKAMS22X4pfL+CmMTY0XYFUzDJRbOvBegyGXqI/I8
d8S0X7iRbAEmfX2uHjh82VprGssF0m6cr+36B32zk5rah/9Hpj63YIS77ntlHCsDGeUAAAAA
AD9oMO/wCjQrIa0K+4EP4oj0MD7HrzjE2WDrR0oStFRpRgWfL4unLINGnw9+Ex03w4xMiPnP
Euyt2e8QaO/vCD25ItuDBYwDT4MywUaNBS+6ybnyVKnEZbdl2m83H6tk4g0MFXwArX+DNeMf
5iwQY2KuK/xFnHJCm41WptZImgWQGSLsAoDOjHmzhJSgb8Rgiy03K7FsBGlbNMz3c5ApQe1o
K2SRKMn9nZE+8yJC+RPgY3orAVVZh9eIB7yj92YgKg4QjNq6NYdbvkVnSKic6uj7Hdrw9G/C
UaTaoZSHsYhy6yn2aFCBLmyPm8UHaqH2rXl88/ht8FgrjgfRN8KL6IqkFYPij7U020UQ0HIp
gA3K9eV3kbM2OFIHkC71PccYH8EYeH6QQZrM85HYdEI/EGFaAWwrJ0o/CA79gcKfcKxjUx4O
mAeFQSy75Xt0bAuPeOylQDrg/S12P5v5DMvMopWfCpOYu3JpAtTgFqWGJDL3FeqiAdxv10WR
mXcxFhYQbsgijcbyQXj/KIWZxELQcyQGZuY8DWb6WMl9GtPfOW2oNhq5PYJ5g++SiyQSoYLP
iFKE+ovgbaIAqB4cPfSYigVKBRmtBkpWSw3e6DxT5pjh5s+utvstl6lNfRpRKhJTu+okBewi
CJpstdULeeW6xPFYWWZwTbrdLvmBRRa/EaHqPyHqGmbUKqJ5OOXNBvH3TLyxpAqhdVFtkyTY
k1fvlCYo
~~~

**W=1,024.** K=11, tick 1,023, unsigned 782 B, signed 854 B.

~~~text
Uk5EMwADAA81L62bj5t+n9lvQc3n1TLuZlDN372QvStngR3T7mWTf2aagYEEP+vD33eLW3ie
G4kNCaZYEXOaJE8alc6HFwLQGssF0m6cr+36B32zk5rah/9Hpj63YIS77ntlHCsDGeUAAAAA
A/9oMO/wCjQrIa0K+4EP4oj0MD7HrzjE2WDrR0oStFRpRgWfL4unLINGnw9+Ex03w4xMiPnP
Euyt2e8QaO/vCD25IW8TQK3k/JBfCMGt4eWBjJOWjvvP2W1Hag5sHsG1b+8AGMSwcNS7zoms
3FnOBSOjMEl6Vbew9BSEPrGWzp7p8wmFSdS3isRneBNv9ZmunXkBSBYvNbj+dA/0wLnkG3oN
DVfeP+6nssCnKTeJpsyxQ2+LY0siRt04RM9wZh6Le+4SyjZ1fxjgzAvJvMZv6kJpVUZqwsp/
QnLaJKUbhR5CRBdsNFDK3SrG/DYr9+G5N48hr+qaS15lAk2UyzX+N4s+BuY2l5YeLRQsic8Y
hHH9qZx1n3XSAzMYaef+tgpgNnUrbhtBVE9drPfbLfuS8NppS927kBfJWX9G7M6FnzHyDzBY
jara7hD1xevH5udxxf/6fwm1nNuUKNmKL+bVv5x9JaxbQiVZp58ahnHndyTSM64CYo4TJeBN
yczg5SDVyYAgFMGFXEphWgGxBofI6cmPqg7mtMAsPps8fMOFgktMJSs4ab6GxlCcSofKU8qj
PhNrkkRccKAWbTB5EN0FxdnpHWShZn6qOG/TJlAf5GjSVuTBVQzAPcmcRIqvThWjaQ0XL7mA
wacxuh6UuCP3mexCnkhqL6XU3Y8VDoK6CuUO6BTyMH0/XR97lemjOkSJWaRmVY2BB4U9sG/x
N8YecN/xIG1WBw+BvWqy5JzBMz1hrUy/qRqJ83zNfTCEGr0jx6wbZtkrv/+7UebggvVDbBPS
xhkj7aLEZQmdkeJOR+awkAEk0+prr1/G3MWzTZuF0RGeMEMB/3baDTvmvF3yklUaHhMINr/Y
5rW6oBMxjDvk/L2HufhVOn9LTqFOT89DAK0=
~~~

**W=65,536.** K=17, tick 65,535, unsigned 974 B, signed 1,046 B.

~~~text
Uk5EMwADABVnnuadCXAXvdWsMqZcMez6edPGkoOwiWSnXEyZvGd3wOqKulqG0z/1ymdXu5fD
ks0ZV5L0jS3JjLaPL0SqiAOJGssF0m6cr+36B32zk5rah/9Hpj63YIS77ntlHCsDGeUAAAAA
//9oMO/wCjQrIa0K+4EP4oj0MD7HrzjE2WDrR0oStFRpRgWfL4unLINGnw9+Ex03w4xMiPnP
Euyt2e8QaO/vCD25FZQ9D05yJQFHOI5DHLYQk2DoWvpLfzKV2kDGov7P8tcpJ5AMJ2UPqsM6
hDv6UoIVKoZ7T1K+U+g5GwWccvPo8B+rawEI2et221ygqolAUabRYSdeODs96eeiiNds+ksp
B8oPLWOhOxUANd9d+JkLn5b0/CeuY3hX2LWxDnjoy4ku8O+yzW/o+JbAsattjCZD6BvgcjDd
NcNchEDqDgeJ1iDFfdJKh3xzy9cgZyXU7h0umQVrqtOevkb3sEJk0MwqGPgRdbhKNSfl2o2/
LEQsof8bvdbkL0NduB7u6QCqCsICIL4qineZBaxN+BU5sKsVL3bdUToO7/SxvXNK3P/q3htD
6E81Xnfekrmtwxs0aFjx/l+pdP1RFm/BB5svL+R7GaL9Chzccp//7YKC9etgaNghV7eCrwj8
4HXtNBsUyHIcPL3MpchpOifnDPbw2/8Hx//g7hLqDScCFehuewLR+BrrtO9hAUfMSfac6TFs
d+0vnw44ubC0gNfN9NkgEYJXLYzxPiRBi7cXOz9EQW9i+wosTfZYMiG+4WrTHCsrzqMdAL+4
qJbUnuBY7ms7cPj33pKeqXNuB29SMsztO4/J0AFIJTLCmacUcndj1y9frFjwuzinbWSrCUfe
Hc6AZ557IEEUAr3t8DWzegnQi83OeQ89+0jZI1QrU7CYb7ItRN0bwcxpILCrdIYteaGJYAJo
ZzfycayKy5MDk7/sRMmCBRskh8gptM/jGI1UeDTqoUTmN/obrO9bPL6gfNyjBtt/IVBu9JpE
QH/B43Uc1RTiVkMUafCWt73EQZF/IlWRbewlaRvyPUxNQfFAN3aTfYM1HGnz3DzLiQv+9qN8
YeuJ3xa1D9Zztdygghe2etF2VbLuOMfzkkwU6V1RnPmewVV5HeWl0E4kB1P9QZScXZFm24xr
7smFvzYzagIjJGPxLfkZBNv6lmEAaRHQEwUo/u/3WJFk5RTvVWIwvE/8wZm4piubslP2Q+WJ
D/eILqHuoNMvsuIYEERCyp5dOiZ9fOg5Dg9pHO/W0G/2ZC21i88Z1xRlRYtIv8WDNVoy32AV
QCA=
~~~

The offline artifact supplies Node 22, Circom 2.2.3 artifacts, snarkjs 0.7.6 and noble curves 2.4.0 as the measured environment, with a local OpenSSL installation for pinned TLS certificates. Shipped proof pools avoid regenerating proofs during replay. The input inventory pins the read-only WASM, PK, VK, registry and Phase 1 backup. To check the submitted paper and numerical provenance from the rolling-nullifiers artifact root, run:

~~~text
python -B v4-pets-accept/paper/verify_v4_paper.py
~~~

To reproduce the relay experiments on a scratch copy of the system artifact, run Node on test/test_relay_v4.mjs and bench/run_long_lived_eval.mjs, relative to that system directory. Fresh run latencies are distinct measurements. The paper checker reads the frozen inputs and the packaged checker makes no solver calls.

## References

[TT] Ilkan Esiyok, Lucjan Hanzlik, Robert Kuennemann, Lena Marie Budde, and Michael Backes. 2020. *Trollthrottle -- Raising the Cost of Astroturfing*. ACNS, 456–476. [arXiv:2004.08836][tt]  
[SC] Kosei Akama, Yoshimichi Nakatsuka, Masaaki Sato, and Keisuke Uehara. 2024. *Scrappy: SeCure Rate Assuring Protocol with PrivacY*. NDSS. [NDSS paper][sc]  
[RLN] Rate-Limiting Nullifier project. n.d. *Formal spec of circom-rln*. Rate-Limiting Nullifier documentation, accessed in 2026. [Specification][rln]  
[PQ] Guru-Vamsi Policharla, Bas Westerbaan, Armando Faz-Hernández, and Christopher A Wood. 2023. *Post-Quantum Privacy Pass via Post-Quantum Anonymous Credentials*. Cryptology ePrint Archive. [IACR ePrint 2023/414][pqpass]  
Ramin Javadi, Zeinab Maleki, and Behnaz Omoomi. 2012. *Local Clique Covering of Graphs*. [arXiv:1210.6965][javadi]  
Gábor Damásdi, Stefan Felsner, António Girão, Balázs Keszegh, David Lewis, Dániel T. Nagy, and Torsten Ueckerdt. 2021. *On Covering Numbers, Young Diagrams, and the Local Dimension of Posets*. SIAM Journal on Discrete Mathematics 35(2), 915–927. [arXiv:2001.06367][damasdi]  
Noga Alon. 2023. *On bipartite coverings of graphs and multigraphs*. [arXiv:2307.16784][alon]  
László Babai and Péter Frankl. 2022. *Linear Algebra Methods in Combinatorics*. Unpublished manuscript, version 2.2, October 2022. [Bibliographic record][babaifrankl]  
Yongjiang Wu, Yongtao Li, Lu Lu, and Lihua Feng. 2026. *Subspace variations of the weighted skew Bollobás theorem*. [arXiv:2603.02698][wu]  
Jens Groth. 2016. *On the Size of Pairing-based Non-interactive Arguments*. EUROCRYPT. [IACR ePrint 2016/260][groth]  
Mihir Bellare and Gregory Neven. 2006. *Multi-Signatures in the Plain Public-Key Model and a General Forking Lemma*. ACM CCS. [Paper][fork]  
Dan Boneh, Xavier Boyen, and Eu-Jin Goh. 2005. *Hierarchical Identity Based Encryption with Constant Size Ciphertext*. EUROCRYPT, 440–456. [IACR ePrint 2005/015][bbg]  
Fabrice Benhamouda, Mariana Raykova, and Karn Seth. 2023. *Anonymous Counting Tokens*. ASIACRYPT. [IACR ePrint 2023/320][act]  
Semaphore project. n.d. *Circuits*. Semaphore V4 documentation, accessed in 2026. [Documentation][semaphore]  
Vitalik Buterin and Christian Reitwiessner. 2017. *Precompiled contracts for optimal ate pairing check on the elliptic curve alt_bn128*. EIP-197. [Specification][eip]

[tt]: https://arxiv.org/abs/2004.08836
[sc]: https://www.ndss-symposium.org/ndss-paper/scrappy-secure-rate-assuring-protocol-with-privacy/
[javadi]: https://arxiv.org/abs/1210.6965
[damasdi]: https://arxiv.org/abs/2001.06367
[alon]: https://arxiv.org/abs/2307.16784
[babaifrankl]: https://theoryofcomputing.org/articles/v018a022/bibliography.html
[wu]: https://arxiv.org/abs/2603.02698
[groth]: https://eprint.iacr.org/2016/260
[fork]: https://cseweb.ucsd.edu/~mihir/papers/multisignatures.pdf
[bbg]: https://eprint.iacr.org/2005/015
[rln]: https://rate-limiting-nullifier.github.io/rln-docs/formal_spec.html
[semaphore]: https://docs.semaphore.pse.dev/technical-reference/circuits
[act]: https://eprint.iacr.org/2023/320
[pqpass]: https://eprint.iacr.org/2023/414
[eip]: https://eips.ethereum.org/EIPS/eip-197
