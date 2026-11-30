"""Verify exact finite path-power covers and exclusions. Python 3, stdlib only."""

import json
from itertools import combinations
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def integer(value, minimum=None):
    require(type(value) is int and (minimum is None or value >= minimum),
            "invalid integer")
    return value


def distinct_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate JSON key")
    return obj


def reject_number(token):
    raise ValueError(f"non-integer JSON number: {token}")


def edges(w, n):
    return [(i, j) for i in range(n) for j in range(i + 1, min(i + w, n))]


def subsets(w, endpoints=False):
    """Each subset in a W-tick interval, optionally with both endpoints forced."""
    end_mask = 1 | (1 << (w - 1)) if endpoints else 0
    for mask in range(1 << w):
        if mask & end_mask == end_mask:
            yield tuple(i for i in range(w) if (mask >> i) & 1)


def primal(row, w, n, k):
    loads, covered = [0] * n, set()
    for support in row["supports"]:
        require(type(support) is list and len(support) >= 2, "short support")
        for i in support:
            require(integer(i, 0) < n, "vertex outside horizon")
            loads[i] += 1
        require(support == sorted(set(support)) and support[-1] - support[0] < w,
                "support is unordered, repeated, or too wide")
        covered.update(combinations(support, 2))
    require(max(loads) <= k and covered == set(edges(w, n)), "incorrect cover")


def uniform(row, w, k):
    m = integer(row["multiplier"], 1)
    weights = [integer(value, 0) for value in row["weights"]]
    require(len(weights) == w - 1, "incorrect distance vector length")
    for support in subsets(w):
        require(sum(weights[j - i - 1] for i, j in combinations(support, 2))
                <= m * len(support), f"failed uniform support {support}")
    excess = sum(weights) - m * k
    require(excess > 0, "no uniform separation")
    ceiling = sum(d * a for d, a in enumerate(weights, 1)) // excess
    require(integer(row["max_horizon"], w - 1) == ceiling, "incorrect horizon bound")
    print(f"  cover requires N <= {ceiling} when N >= W")


def finite(row, w, n, k):
    loads = [integer(value, 0) for value in row["vertex_costs"]]
    credits = [integer(value) for value in row["start_credits"]]
    require(len(loads) == n and len(credits) == n - w + 1, "incorrect dual dimensions")
    legal, weights = set(edges(w, n)), {}
    for i, j, value in row["edge_values"]:
        edge = (integer(i, 0), integer(j, 0))
        require(edge in legal and edge not in weights, "illegal or repeated edge key")
        weights[edge] = integer(value, 0)
    for relative in subsets(w, endpoints=True):
        for start, credit in enumerate(credits):
            support = tuple(start + i for i in relative)
            value = sum(weights.get(edge, 0) for edge in combinations(support, 2))
            require(value <= sum(loads[i] for i in support) + credit,
                    f"failed normalized support {support}")
    gap = sum(weights.values()) - k * sum(loads) - sum(credits)
    require(gap == integer(row["integer_gap"], 1), "incorrect or nonpositive dual gap")
    print(f"  {len(credits) * (1 << (w - 2))} support inequalities, gap {gap:,}")


def frontier(w, n, k):
    """Process normalized starts. Retain only loads and edges of future ticks."""
    starts = n - w + 1
    edge_bits = {edge: 1 << bit for bit, edge in enumerate(edges(w, n))}
    outgoing = [0] * n
    for (i, _), bit in edge_bits.items():
        outgoing[i] |= bit
    # Every start must use its two endpoints. Charge these before adding interiors.
    mandatory = tuple(int(i < starts) + int(i >= w - 1) for i in range(n))
    states = {(mandatory, 0)} if max(mandatory) <= k else set()
    for start in range(n):
        if not states:
            return
        supports = subsets(w, endpoints=True) if start < starts else [()]
        choices = []
        for support in supports:
            bits = sum(edge_bits[start + i, start + j] for i, j in combinations(support, 2))
            choices.append((set(support[1:-1]), bits))
        successors = set()
        for loads, covered in states:
            missing = outgoing[start] & ~covered
            for interior, bits in choices:
                if missing & ~bits or any(loads[i] >= k for i in interior):
                    continue
                suffix = tuple(loads[i] + (i in interior) for i in range(1, len(loads)))
                successors.add((suffix, (covered | bits) & ~outgoing[start]))
        states = successors
    require(not states, "frontier found a feasible cover")


def verify(data):
    required = {
        "primal": {(w, w + 2, 2) for w in range(5, 9)} | {(w, w + 6, 3) for w in range(5, 9)}
                  | {(9, 23, 4), (10, 23, 4)},
        "uniform": {(w, None, 4) for w in range(9, 13)},
        "finite": {(9, 56, 4), (9, 72, 4), (10, 41, 4), (10, 47, 4), (10, 60, 4), (11, 48, 4)},
        "frontier": {(w, w + 3, 2) for w in range(5, 9)} | {(w, w + 7, 3) for w in range(5, 9)},
    }
    require(type(data) is dict and set(data) == set(required), "unknown certificate groups")
    for kind, rows in data.items():
        require(type(rows) is list, f"{kind} must contain a list of cases")
        seen = set()
        for row in rows:
            w, k = integer(row["window"], 2), integer(row["budget"], 1)
            n = None if kind == "uniform" else integer(row["horizon"], w)
            case = (w, n, k)
            require(case not in seen, "duplicate case")
            seen.add(case)
            print(f"{kind}: W={w}, K={k}" + (f", N={n}" if n is not None else ""))
            if kind == "primal":
                primal(row, w, n, k)
            elif kind == "uniform":
                uniform(row, w, k)
            elif kind == "finite":
                finite(row, w, n, k)
            else:
                frontier(w, n, k)
        require(required[kind] <= seen, f"missing required {kind} case")


if __name__ == "__main__":
    path = Path(__file__).with_name("cover_certificates.json")
    try:
        verify(json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=distinct_object,
                          parse_float=reject_number, parse_constant=reject_number))
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise SystemExit(f"Verification failed: {error}") from error
    print("All cover certificates verified using exact integers.")
