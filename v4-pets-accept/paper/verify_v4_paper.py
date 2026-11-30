"""Check the submission's tables, frozen measurements, wire examples and covers."""

import base64
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP
import gzip
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
import re
from statistics import mean, stdev
import subprocess
import sys
from urllib.parse import unquote, urlsplit


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SYSTEM = HERE.parent / "system"
THEORY = ROOT / "v3-pets-final/theory-and-paper"
V3 = ROOT / "v3-pets-final/system"
FROZEN = {
    "bench/long-lived-results.json": "933070565674634d10b572ea428efb7733a1c15abc8ef0f506f9a1d2f0ba3e93",
    "test/relay-v4-results.json": "f4836aaf0447d3aafa280e85bd93af4d3dca2ac611d09ebdafb7decae8f9a185",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inventory(directory):
    entries = {}
    for line in (directory / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, name = line.split(maxsplit=1)
        require(name not in entries and re.fullmatch("[0-9a-f]{64}", digest),
                f"invalid manifest entry {name}")
        entries[name] = digest
    return entries


def frozen(directory, name, pin=None):
    digest = inventory(directory).get(name)
    data = (directory / name).read_bytes()
    require(sha256(data).hexdigest() == digest, f"manifest mismatch: {name}")
    require(pin is None or digest == pin, f"frozen digest changed: {name}")
    return data


def fixed(value, digits=2):
    # toFixed in the archived renderer rounds a binary double, ties away from zero.
    return str(Decimal.from_float(value).quantize(Decimal(1).scaleb(-digits),
                                                  rounding=ROUND_HALF_UP))


def integer(value):
    return f"{value:,}"


def quantiles(samples):
    samples = sorted(samples)
    return [samples[ceil(p * len(samples)) - 1] for p in (0.50, 0.95, 0.99)]


def triple(values):
    return " / ".join(fixed(value) for value in values)


def label(trial):
    prefix = "Direct Dyadic" if trial["mode"] == "dyadic" else "Aligned RLN"
    return f"{prefix} {integer(trial['width'])}"


def rows(markdown, header):
    matching = [match.start() for match in re.finditer(r"(?m)^" + re.escape(header), markdown)]
    require(len(matching) == 1, f"missing or ambiguous table: {header}")
    block = markdown[matching[0]:].split("\n\n", 1)[0].splitlines()[2:]
    return [tuple(cell.strip() for cell in line.strip("|").split("|")) for line in block]


def table(markdown, header, expected):
    actual = rows(markdown, header)
    expected = [tuple(map(str, row)) for row in expected]
    require(len(actual) == len(expected), f"wrong row count for {header}")
    for number, (observed, target) in enumerate(zip(actual, expected), 1):
        require(observed == target, f"row {number} in {header}: {observed} != {target}")


def prose(markdown, *strings):
    for string in strings:
        require(string in markdown, f"missing or changed claim: {string}")


def check_benchmark(markdown, bench):
    trials = bench["trials"]
    require(bench["complete"] and len(trials) == 8, "eight complete histories required")
    method = bench["methodology"]
    require(method["order"] == [dict(mode=t["mode"], width=t["width"], round=t["round"])
                                for t in trials], "counterbalanced order mismatch")
    request_rows, storage_rows = [], []
    proof_pools = {}
    for t in trials:
        clients, server = t["rawClient"], t["rawServer"]
        trial_name = f"{label(t)} R{t['round'] + 1}"
        end_to_end = quantiles(c["rttMs"] for c in clients)
        counts = Counter(item["kind"] for item in clients)
        require(counts == t["kindCounts"] == trials[0]["kindCounts"], trial_name)
        require(end_to_end == [t["endToEndMs"][q] for q in ("p50", "p95", "p99")],
                f"latency mismatch: {trial_name}")
        require(len(clients) == len(server) == t["requests"] == t["matchedOracle"]
                == t["accepts"] + t["rejects"], f"decision counts: {trial_name}")
        require(sum(c["status"] == 202 for c in clients) == t["accepts"]
                and sum(c["status"] == 400 for c in clients) == t["rejects"]
                and sum("groth16Ms" in item for item in server) == t["realGroth16"],
                f"stored counters disagree: {trial_name}")
        for client in clients:
            if client["kind"] == "crossBoundary":
                require((client["status"] == 202) == (t["mode"] == "aligned"),
                        f"boundary outcome: {trial_name}")
            if client["kind"] == "freshRetry":
                require(client["status"] == 202, f"fresh retry outcome: {trial_name}")
        invalid_proofs = sum(c["kind"] == "badProof" and "groth16Ms" in s
                             for c, s in zip(clients, server))
        require(invalid_proofs == counts["badProof"], f"invalid-proof calls: {trial_name}")
        season_ticks = [sample["tick"] for sample in t["storageTimeline"][::4]]
        require(len(season_ticks) == 8 and
                all(b - a == 3 * t["width"] for a, b in zip(season_ticks, season_ticks[1:])),
                f"experiment-clock season gaps: {trial_name}")
        require(t["credentialCount"] == method["activeCredentials"]
                and t["concurrentClients"] == method["connectionsPerBatch"]
                and t["distinctProofInputsUsed"] + 1 == t["uniquePlannedProofs"]
                and len(t["rotations"]) == 1, f"workload shape: {trial_name}")
        for count, rate in (("requests", "requestPerSecond"), ("accepts", "acceptPerSecond"),
                            ("rejects", "rejectPerSecond")):
            require(abs(t[count] * 1000 / t["wallMs"] - t[rate]) < 1e-10,
                    f"wall-clock rate: {trial_name}")
        pressure = t["pressure"]
        require(pressure["held"] == t["maximumAdmitted"] == method["connectionsPerBatch"]
                and pressure["offeredConcurrent"] - pressure["held"] == pressure["rejectedBeforeRead"] == 4
                and pressure["groth16Calls"] == 0, f"pressure mismatch: {trial_name}")
        for hit in t["proofBatchDigests"]:
            record = proof_pools.get(hit["file"])
            if record is None:
                packed = frozen(SYSTEM, hit["file"], hit["sha256"])
                pool = json.loads(gzip.decompress(packed))
                bodies = [bytes.fromhex(entry["body"]) for entry in pool["records"]]
                preludes = {body[:-256] for body in bodies}
                require(len(preludes) == len(bodies) == t["uniquePlannedProofs"],
                        f"repeated statement in {hit['file']}")
                require(pool["profile"] == f"{t['mode']}-{t['width']}", f"proof profile: {trial_name}")
                proof_pools[hit["file"]] = hit["sha256"]
            else:
                require(record == hit["sha256"], f"proof-pool pin changed: {trial_name}")
        request_rows.append((
            trial_name, integer(t["requests"]), f"{integer(t['accepts'])} / {integer(t['rejects'])}",
            integer(t["realGroth16"]), fixed(t["requestPerSecond"]), fixed(t["acceptPerSecond"]),
            fixed(t["rejectPerSecond"]), triple(end_to_end),
        ))
        files = t["finalStorage"]
        peak = max(x["storage"]["snapshot.json"] for x in t["storageTimeline"])
        storage_rows.append((
            trial_name, integer(t["peakLiveTags"]), integer(t["peakLiveReceipts"]),
            f"{fixed(files['snapshot.json'] / 1024, 1)} / {fixed(peak / 1024, 1)}",
            fixed(files["events.wal"] / 2**20), fixed(files["public_feed.ndjson"] / 2**20),
            fixed(t["peakRssBytes"] / 2**20), fixed(pressure["latencyMs"]["p50"]),
        ))
    table(markdown, "| Trial | Requests | Accept / reject", request_rows)
    caption = next(line for line in markdown.splitlines() if line.startswith("**Table 2.**"))
    first_trial = trials[0]
    prose(caption, "repeat the same frozen proof pool",
          f"{integer(first_trial['distinctProofInputsUsed'])} planned inputs",
          f"{first_trial['kindCounts']['badProof']} invalid-proof calls",
          f"{integer(first_trial['realGroth16'])} Groth16 calls",
          f"{method['connectionsPerBatch']} outstanding requests",
          r"separates seasons by \(3W\) ticks")
    table(markdown, "| Trial | Peak live tags", storage_rows)
    table(markdown, "| Attempt type | Requests per trial",
          [(kind, integer(count)) for kind, count in trials[0]["kindCounts"].items()])

    stage_names = {
        "ingressMs": "Read admitted HTTPS body", "queueMs": "Wait for sequencer",
        "bindingMs": "Decode, message/nonce check and tick", "signingMs": "Ed25519 signing",
        "subgroupMs": "Decode proof and subgroup checks", "groth16Ms": "Groth16 verification",
        "walMs": "WAL append, fsync and apply", "checkpointMs": "Checkpoint",
        "outboxMs": "Feed fsync and WAL acknowledgement", "serverMs": "Server handler through reply",
    }
    grouped_rows, pooled_rows = [], []
    for width in (64, 65536):
        for mode in ("dyadic", "aligned"):
            pair = [t for t in trials if (t["width"], t["mode"]) == (width, mode)]
            require(len(pair) == 2 and {t["round"] for t in pair} == {0, 1}, "profile pairing")
            profile = label(pair[0])
            metrics = [[t["requestPerSecond"] for t in pair]]
            metrics += [[t["endToEndMs"][q] for t in pair] for q in ("p50", "p95", "p99")]
            grouped_rows.append((profile, *(f"{fixed(mean(xs))} ± {fixed(stdev(xs))}" for xs in metrics)))
            all_clients = [c for t in pair for c in t["rawClient"]]
            all_server = [s for t in pair for s in t["rawServer"]]
            stages = [
                ("New TLS handshake", [c["handshakeMs"] for c in all_clients if c["freshTls"]]),
                ("Accepted E2E", [c["rttMs"] for c in all_clients if c["status"] == 202]),
                ("Rejected E2E", [c["rttMs"] for c in all_clients if c["status"] == 400]),
            ]
            stages.extend((title, [s[key] for s in all_server if key in s])
                          for key, title in stage_names.items())
            pooled_rows.extend((profile, title, integer(len(xs)), triple(quantiles(xs)))
                               for title, xs in stages)
    table(markdown, "| Profile | Requests/s mean", grouped_rows)
    table(markdown, "| Profile | Stage | Samples", pooled_rows)
    direct = [t for t in trials if label(t) == "Direct Dyadic 65,536"]
    rates = [t["requestPerSecond"] for t in direct]
    total_requests = integer(sum(t["requests"] for t in trials))
    total_calls = integer(sum(t["realGroth16"] for t in trials))
    require(all(t["uniquePlannedProofs"] == trials[0]["uniquePlannedProofs"]
                and t["distinctProofInputsUsed"] == trials[0]["distinctProofInputsUsed"] for t in trials),
            "proof counts differ among profiles")
    prose(markdown, f"{total_requests} HTTPS requests and {total_calls} real Groth16 verifications",
          f"{total_requests} timed HTTPS requests and {total_calls} real Groth16 verifications",
          f"{integer(trials[0]['uniquePlannedProofs'])} distinct proof statements",
          f"{integer(trials[0]['distinctProofInputsUsed'])}, reserving a fresh statement",
          f"{method['activeCredentials']} active credentials per trial",
          f"{integer(method['registryCapacity'])} synthetic leaves",
          f"checkpoint is attempted every {method['checkpointsEveryOrderedDecisions']} ordered decisions",
          f"{integer(max(t['peakLiveTags'] for t in direct))} peak live tags",
          f"{integer(max(t['peakLiveReceipts'] for t in direct))} peak live receipts",
          rf"{fixed(mean(rates))}\pm{fixed(stdev(rates))}",
          f"{trials[0]['kindCounts']['crossBoundary']} cross-boundary attempts",
          f"{trials[0]['kindCounts']['freshRetry']} reticked proofs",
          "zero accepted proof reuse within a history")


def check_conformance(markdown, bench, checks):
    tests = checks["differential"]
    request_counts = {kind: value for kind, value in tests["counts"].items() if kind != "rotation"}
    require(sum(request_counts.values()) == tests["agreement"] == tests["requests"]
            and tests["observerBoundary"] and tests["plaintextQuotaViolations"] == 0
            and tests["acceptedFeedRows"] == request_counts["ACCEPTED"] and len(tests["restarts"]) == 2,
            "mixed conformance counters")
    table(markdown, "| Outcome | Requests", list(request_counts.items()))
    table(markdown, "| Mixed-history reopen | Frames replayed", [
        (i, r["replayed"], fixed(r["reopenMs"]), fixed(r["drainMs"]), r["truncatedBytes"])
        for i, r in enumerate(tests["restarts"], 1)
    ])
    crashes = []
    for c in checks["crashes"]:
        s = c["startup"]
        crashes.append((c["interruption"], c["feedBeforeRestart"], s["pending"],
                        f"{s['pushed']} / {s['deduplicated']}", fixed(s["reopenMs"]), fixed(s["drainMs"]),
                        s["replayed"], s["truncatedBytes"], c["feedAfterRetry"]))
    table(markdown, "| Interruption | Feed rows before", crashes)
    recovery = [t["recovery"] for t in bench["trials"] if t["recovery"]]
    require(len(recovery) == 1 and recovery[0]["exactOnce"] and recovery[0]["pendingDelivered"] == 1,
            "accept-heavy outbox evidence")
    runs = recovery[0]["runs"]
    require(all(r["acceptedRecovered"] == r["afterCount"] == r["beforeCount"] + 1
                and r["pushed"] == 1 for r in runs), "accept-heavy counters")
    table(markdown, "| Separate accept-heavy recovery", [
        (r["kind"], integer(r["acceptedRecovered"]), integer(r["replayed"]),
         fixed(r["reopenMs"]), fixed(r["drainMs"])) for r in runs
    ])
    retick = checks["retick"]
    require(retick["newProofGeneratedOnline"] and retick["sameMessageAndNonce"]
            and retick["publishedOnce"] and all(checks["ttl"].values())
            and checks["revocation"]["sequenceAdvancedAtSameTick"], "retick, TTL or revocation evidence")
    require(checks["immutable"]["storeAndVerifier"] and checks["ingress"]["tls13AndPinnedPeer"]
            and checks["ingress"]["groth16"] == checks["ingress"]["orderSignatures"] == 0
            and checks["ingress"]["backpressure"] == 503 and checks["checkpoint"]["feedRecords"] == 1,
            "transport, early rejection, immutability or checkpoint evidence")
    prose(markdown, f"{integer(runs[0]['acceptedRecovered'])} accepts",
          f"{tests['agreement']}/{tests['requests']}",
          f"{tests['acceptedFeedRows']} feed rows", f"{integer(tests['checkedTagEncodings'])} candidate",
          f"allow {tests['capacityOnlyWouldPermitLaneConflicts']} same-lane failures",
          f"tick {checks['revocation']['tick']}",
          f"a same-lane conflict at {retick['rejectedAt']} is followed by a stale proof at {retick['freshTick']}",
          f"{fixed(retick['regenerationMs'])} ms", f"about {fixed(retick['regenerationMs'] / 1000)} s")


def check_covers(markdown):
    certs = json.loads(frozen(THEORY, "cover_certificates.json",
                             "dabe4039f2e200bc9568fb58409d05a979c6a34e29ba29db7d63ef2e04b6c04d"))
    table(markdown, r"| \(W\) | \(m\) | Nonzero distance", [
        (x["window"], x["multiplier"],
         r"\(" + r",\ ".join(f"{d}\\mapsto{a}" for d, a in enumerate(x["weights"], 1) if a) + r"\)",
         x["max_horizon"]) for x in certs["uniform"]
    ])
    table(markdown, "| Width | Horizon | Load excluded", [
        (x["window"], x["horizon"], x["budget"],
         integer((x["horizon"] - x["window"] + 1) * 2**(x["window"] - 2)), integer(x["integer_gap"]))
        for x in certs["finite"]
    ])
    expected = {}
    for w in range(2, 17):
        upper = (w - 1).bit_length() + 1
        lower = next(k for k in range(1, upper + 1) if 2**k >= w + k)
        finite = [c["budget"] + 1 for g in ("uniform", "finite", "frontier")
                  for c in certs[g] if c["window"] == w]
        require(max([lower, *finite]) == upper, f"no tight result at {w}")
        expected[w] = upper
    observed = {}
    for group, optimum, evidence in rows(markdown, r"| Width \(W\) | Long-horizon optimum"):
        if "–" in group:
            a, b = map(int, group.split("–"))
            widths = range(a, b + 1)
        else:
            widths = map(int, group.split(","))
        for w in widths:
            require(w not in observed, f"duplicate width {w}")
            observed[w] = int(optimum)
            if 5 <= w <= 11:
                witnesses = [c["horizon"] for c in certs["primal"]
                             if c["window"] == w and c["budget"] == int(optimum) - 1]
                exclusions = [c["horizon"] for g in ("frontier", "finite") for c in certs[g]
                              if c["window"] == w and c["budget"] == int(optimum) - 1]
                require(all(rf"\(N={n}\)" in evidence for n in witnesses + [min(exclusions)]),
                        f"finite evidence in optimum table at {w}")
            elif w == 12:
                upper_n = next(c["max_horizon"] for c in certs["uniform"] if c["window"] == w)
                require(rf"\(N={upper_n + 1}\)" in evidence, "width 12 exclusion")
    require(observed == expected, "incorrect or missing long-horizon optima")
    prose(markdown, r"remain open at \(W\in\{9,10,11,12\}\)")
    checker = "verify_covers_standalone.py"
    source = frozen(THEORY, checker)
    require(len(source.splitlines()) == 155, "standalone checker length")
    subprocess.run([sys.executable, "-B", str(THEORY / checker)], cwd=THEORY, check=True,
                   stdout=subprocess.DEVNULL)


def check_archive_and_vectors(markdown):
    legacy = json.loads(frozen(V3, "bench/sustained-10k-results.json"))
    rows_v3 = legacy["rows"]
    require(len(rows_v3) == 12 and all((t["trials"], t["requestsPerTrial"]) == (625, 16) for t in rows_v3),
            "archive workload qualification")
    total = integer(sum(t["accepts"] for t in rows_v3))
    verified = integer(sum(t["realGroth16Verifications"] for t in rows_v3))
    archived = next(t for t in rows_v3 if t["mode"] == "dyadic" and t["width"] == 65536)
    latency = triple(archived["ingressToCommitMs"][q] for q in ("p50", "p95", "p99"))
    prose(markdown, f"{total} commits and {verified} verification calls",
          f"{fixed(archived['ingressToCommitReqS'], 1)} requests/s ({latency} ms")
    v3_burst = json.loads(frozen(V3, "test/conformance-results.json"))["boundaryBurst"]
    proto = v3_burst["dyadic"]
    prose(markdown, f"{proto['accepted']}/{proto['groth16']} direct and "
          f"{v3_burst['aligned']['accepted']}/{v3_burst['aligned']['groth16']} aligned")
    vectors = re.findall(r"\*\*W=([\d,]+)\.\*\* K=(\d+), tick ([\d,]+), unsigned ([\d,]+) B, "
                         r"signed ([\d,]+) B\.\n\n~~~text\n([A-Za-z0-9+/=\n]+)\n~~~", markdown)
    require(len(vectors) == 3, "three portable wire vectors required")
    for values, width in zip(vectors, (64, 1024, 65536)):
        w, k, tick, unsigned, signed = [int(x.replace(",", "")) for x in values[:5]]
        body = base64.b64decode(values[5].replace("\n", ""), validate=True)
        pool = json.loads(frozen(V3, f"bench/proof-pools/dyadic-{width}-pool.json"))
        require(body == bytes.fromhex(pool["bodies"][0]) and body[:6] == b"RND3\x00\x03"
                and k == width.bit_length() and int.from_bytes(body[6:8], "big") == k + 4
                and w == width and tick == int.from_bytes(body[104:110], "big")
                and unsigned == len(body) == 430 + 32 * k and signed == unsigned + 72,
                f"vector mismatch at width {width}")
    old = json.loads(frozen(ROOT / "v2-pets-upgrade", "bench/crossover-results.json"))
    pairing = next(row for row in old["rows"] if row["width"] == 65536 and row["scheme"] == "radix"
                   and row["depth"] == 2)
    latencies = pairing["latency"]
    for key in ("groth16VerifyMs", "decodeMs", "msmMs", "pairingMs"):
        prose(markdown, fixed(latencies[key]["p50"]) + " ms")
    direct_signed = archived["transportBytes"]
    projected = 907 - 171 + 174 + 32 + 72
    net = 65536 + 1152 - 1856
    crossover = 1 + net // (direct_signed - projected)
    prose(markdown, f"{integer(direct_signed)} B signed", f"{integer(projected)} B projected",
          f"{integer(net)} B setup", f"{integer(crossover)} submissions")
    require((pairing["uploadBytes"], pairing["clockTableBytes"], pairing["vkBytes"]) == (907, 65536, 1152),
            "archived pairing transport inputs")


def check_links_and_placeholders(markdown):
    # The crash table describes a real startup state, not unfinished prose.
    header = "| Interruption | Feed rows before | Pending outbox at startup |"
    require(markdown.count(header) == 1, "short-crash outbox column")
    draft = markdown.replace(header, "| Interruption | Feed rows before | Outbox at startup |", 1)
    require(not re.search(r"(?i)\b(?:TBD|TODO|PENDING|XXX|awaiting|placeholder)\b|@@|\|\s*\?\s*\|",
                          draft), "placeholder marker")
    headings = {re.sub(r"[^\w\s-]", "", line.lstrip("# ").lower()).replace(" ", "-")
                for line in markdown.splitlines() if line.startswith("#")}
    inline = re.findall(r"\]\(\s*<?([^)\s>]+)", markdown)
    references = re.findall(r"(?m)^\[[^\]\n]+\]:\s*<?([^\s>]+)", markdown)
    for item in inline + references:
        url = urlsplit(item)
        if url.scheme in {"https", "http"}:
            require(not url.path.endswith(".md"), f"essential claims cannot link external Markdown: {item}")
            continue
        if url.path:
            path = HERE / unquote(url.path)
            require(path.exists(), f"broken local link: {item}")
            require(path.suffix.lower() != ".md", f"dependency on local Markdown: {item}")
        elif url.fragment:
            require(unquote(url.fragment) in headings, f"missing heading: {item}")
    defined = set(re.findall(r"(?m)^\[([^\]\n]+)\]:", markdown))
    used = set(re.findall(r"\]\[([^\]\n]+)\]", markdown))
    require(used <= defined, f"missing citation references: {used - defined}")


def check_submission_source(markdown, tex):
    preamble = r"\documentclass[sigconf,anonymous,review]{acmart}" + "\n" + r"\usepackage{popets}"
    require(tex.startswith(preamble), "expected official 2027 submission preamble")
    require(not re.search(r"\\(?:geometry|newgeometry|author|affiliation|email)\s*(?:\{|\[)", tex),
            "submission overrides layout or supplies author metadata")
    required = (r"\section{Conclusion}", r"\appendix", r"\begin{ethics}", r"\begin{openscience}",
                r"\begin{ai}", r"\begin{thebibliography}", r"\section{Verifying the finite results}")
    offsets = [tex.find(tag) for tag in required]
    require(all(offset >= 0 for offset in offsets) and offsets == sorted(offsets),
            "submission sections missing or out of order")
    for source in (markdown, tex):
        prose(source, "We did not submit this work to an institutional review board (IRB)",
              "publicly released under a permissive open-source license upon acceptance, with nothing withheld",
              "alongside the paper through the PoPETs anonymous review portal",
              "includes pinned SHA-256 digests and offline reproduction scripts")
    prose(markdown, "## Ethical Considerations", "## Open Science", "## AI contribution disclosure",
          "https://eprint.iacr.org/2016/260",
          "László Babai and Péter Frankl", "version 2.2, October 2022")
    require("https://eprint.iacr.org/2016/260" in tex and
            r"\textbf{Pending outbox}\\\textbf{at startup}" in tex, "submission errata missing")


def main():
    markdown = (HERE / "PETS-PAPER-V4.md").read_text(encoding="utf-8")
    check_links_and_placeholders(markdown)
    inputs = [json.loads(frozen(SYSTEM, name, pin)) for name, pin in FROZEN.items()]
    table(markdown, "| Frozen numeric input | SHA-256", FROZEN.items())
    check_benchmark(markdown, inputs[0])
    check_conformance(markdown, *inputs)
    check_covers(markdown)
    check_archive_and_vectors(markdown)
    prose(markdown, "one durable row per committed outbox item under local process crashes",
          "Private HTTP 202 acknowledges durable admission",
          "a committed-record interface after feed sync",
          "field-level confidentiality of the tested public projection",
          "network traffic analysis and the submitter's private receipts")
    template = {
        "acmart.cls": "6895475b24fe526c12831f5cc1d16f37218ce5d65161f811dde4bce8dc4551b9",
        "popets.sty": "3e870fc0147f0f6f4652bff876008a407a29014eed3f5567ca3b6e1d8b6afcaf",
        "cc-by-4.pdf": "824f2a11d2434c8bbc2a6610cceb551fba641c4c7f2d09da899c2d7c5de44bcd",
        "ACM-Reference-Format.bst": "ee0d9fd846b95ca8b9b7721e8d9aaa066c64c9e7a61284c6315cfbb844794a39",
    }
    package = {"PETS-PAPER-V4.md", "verify_v4_paper.py", "popets_submission.tex",
               "popets_submission.pdf", *template}
    require(set(inventory(HERE)) == package, "paper manifest inventory")
    for filename in sorted(package):
        frozen(HERE, filename, template.get(filename))
    check_submission_source(markdown, (HERE / "popets_submission.tex").read_text(encoding="utf-8"))
    print("PASS: frozen digests, v4 tables and recovery, archived counts, packet vectors, covers W=2..16.")
    print("PASS: unchanged PoPETs 2027 template files and official submission sections.")
    print("PASS: no placeholders, broken local links or Markdown dependencies.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Paper verification failed: {error}") from error
