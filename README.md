# Rolling Nullifiers (`@hmz-fig/rolling-nullifiers`)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-informational.svg)](./package.json)
[![Zenodo DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24942406.svg)](https://doi.org/10.5281/zenodo.24942406)

Zero-dependency JavaScript/ESM implementation, CLI, Node.js HTTP/Express middleware, Circom 2.1 reference circuits, and standalone interactive browser widget for **Direct Dyadic fixed equality labels** — enforcing **exact rolling-window anonymous rate limits** with $1 + \lceil \log_2 W \rceil$ tags per request, zero epoch-boundary double-spend, bounded $O(1)$ bucket eviction, and cross-window unlinkability.

> **Paper:** [*Fixed Equality Labels for Exact Rolling Rate Limits*](./paper/rolling-nullifiers.pdf) · **Zenodo Archive:** [10.5281/zenodo.24942406](https://doi.org/10.5281/zenodo.24942406)

---

### 中文简介

本项目是论文 [*Fixed Equality Labels for Exact Rolling Rate Limits*](./paper/rolling-nullifiers.pdf) 的个人开源实现与可复用组件库（`@hmz-fig/rolling-nullifiers`，零外部依赖，Node.js $\ge 18$）：

- **精确滑动窗口去重（零边界双花）**：使用直接二进覆盖（Direct Dyadic Cover），每个请求仅需发出 $1 + \lceil \log_2 W \rceil$ 个固定等价标签；任意两个时刻 $t, u$ 共享至少一个标签当且仅当 $|t - u| < W$，彻底消除传统固定时间片在窗口边界处的双倍突发漏洞。
- **跨窗口不可链接与拒绝隐私**：同一用户跨窗口（$|t - u| \ge W$）的标签集合完全不相交；支持统一拒绝响应（`HTTP 400 "not accepted"`），避免泄露冲突原因或配额槽位占用情况；服务端仅保留最近至多 2 个粗粒度区块即可完成 $O(1)$ 过期淘汰。
- **开箱即用**：内置 ESM 库 API、Node HTTP / Express 中间件、命令行工具（`cover` / `tag` / `simulate` / `bench`）、零构建单文件交互式浏览器组件 [`demo/index.html`](./demo/index.html)，以及配套的 Circom 2.1 参考电路 [`circuits/`](./circuits/)。

---

## How Direct Dyadic Fixed Equality Labels Work

For any integer rolling window $W \ge 1$ and discrete tick $t \ge 0$, write $b = \lfloor t / W \rfloor$, $x = t \bmod W$, and $m = \lceil \log_2 W \rceil$. Direct Dyadic emits $1 + m$ deterministic labels:

$$
L(t) = \bigl((\text{"block"}, b),\; B_0(t), \dots, B_{m-1}(t)\bigr), \qquad
B_j(t) = \bigl(\text{"boundary"},\; b + \mathrm{bit}_j(x),\; j,\; \lfloor x / 2^{j+1} \rfloor\bigr).
$$

**Exact Rolling-Conflict Invariant (for every $W \ge 1$ and all ticks $t, u \ge 0$):**

$$
L(t) \cap L(u) \neq \emptyset \iff |t - u| < W.
$$

Each label is evaluated under a domain-separated per-lane PRF (`HMAC-SHA256` in Node.js and browser `SubtleCrypto`; `Poseidon` inside the Circom circuits):

- **Exact rolling quota**: No boundary double-spend across coarse seams $bW - 1 \to bW$.
- **Near-optimal label load**: $1 + \lceil \log_2 W \rceil$ labels per request matches the long-horizon all-cuts lower bound $2^K \ge W + K$ for all powers of two (e.g., 7 labels for $W = 64$).
- **Bounded server state**: Only buckets $b - 1$ and $b$ can hold live tags; older buckets are evicted in $O(1)$.
- **Rejection privacy**: Rejected attempts never mutate the tag index and can be projected to a uniform `400 "not accepted\n"` reply (`publicAdmissionReply`).

## Repository Layout

| Path | Description |
| --- | --- |
| `src/dyadic.mjs` | Exact Direct Dyadic cover $L(t)$, all-cuts lower bound, and invariant checker |
| `src/nullifier.mjs` | Domain-separated HMAC-SHA256 tag generator and `RollingClient` offline lane tracker |
| `src/limiter.mjs` | `RollingRateLimiter`, `MemoryStore` (with `toJSON`/`fromJSON`), `publicAdmissionReply`, and `createHttpMiddleware` |
| `src/index.mjs` | Public ESM entry point |
| `bin/rolling-cli.mjs` | CLI (`cover`, `tag`, `simulate`, `bench`) |
| `demo/index.html` | Self-contained, zero-build interactive browser widget (Web Crypto `SubtleCrypto`) |
| `examples/http-server.mjs` | Zero-dependency Node.js HTTP server example |
| `circuits/` | Circom 2.1 reference circuits (`authorization.circom`, `dyadic64.circom`, `stable64.circom`) |
| `test/rolling.test.mjs` | `node --test` verification suite |
| `paper/rolling-nullifiers.pdf` | Full paper PDF |

## Quick Start

Requires **Node.js >= 18** (zero runtime dependencies).

### 1. Library API

```js
import {
  RollingClient,
  RollingRateLimiter,
  dyadicCover,
} from '@hmz-fig/rolling-nullifiers';

// Inspect exact Direct Dyadic cover L(t)
const cover = dyadicCover(63, 64); // 7 fixed equality labels (block + 6 boundary slots)

// Anonymous fixed-label mode (server never sees client secret or lane index)
const limiter = new RollingRateLimiter({ windowTicks: 64, maxRequests: 2, uniformRejection: true });
const client = new RollingClient({ secret: 'client-secret', scope: 'api', windowTicks: 64, maxRequests: 2 });

const req1 = client.prepareRequest({ tick: 63, markAccepted: true });
const res1 = limiter.admitTags({ tags: req1.tags, tick: 63 }); // -> { accepted: true, status: 202, body: 'accepted\n' }

// Managed server-side quota mode (automatic lane selection across 0..K-1)
const managed = new RollingRateLimiter({ windowTicks: 10, maxRequests: 2, scope: 'login' });
managed.consume({ secret: 'alice', tick: 9 });  // accepted (lane 0)
managed.consume({ secret: 'alice', tick: 10 }); // accepted (lane 1)
managed.consume({ secret: 'alice', tick: 11 }); // rejected (RATE_CONFLICT, retryAfterTicks: 8)
managed.consume({ secret: 'alice', tick: 19 }); // accepted (lane 0 expired at 9 + 10)
```

### 2. Node.js HTTP / Express Middleware

```js
import http from 'node:http';
import { createHttpMiddleware } from '@hmz-fig/rolling-nullifiers';

const guard = createHttpMiddleware({
  windowTicks: 10,
  tickMs: 1000,
  maxRequests: 2,
  mode: 'auto',           // uses x-rolling-tags when present, else keyGenerator(req)
  uniformRejection: true, // constant HTTP 400 "not accepted\n" on all rejections
});

http.createServer((req, res) => {
  guard(req, res, () => {
    res.statusCode = 202;
    res.end('accepted\n');
  });
}).listen(3000);
```

Run the bundled zero-dependency demo server (serves both `/api/resource` and the browser widget at `/`):

```bash
npm run demo
```

### 3. CLI

```bash
node bin/rolling-cli.mjs --help
node bin/rolling-cli.mjs cover --window 64 --tick 127 --compare 128 --verify
node bin/rolling-cli.mjs tag --window 64 --tick 42 --secret demo-secret --lane 0
node bin/rolling-cli.mjs simulate --window 10 --quota 2 --ticks 0,3,9,10,11,13,20
node bin/rolling-cli.mjs bench --window 64 --ops 5000
```

### 4. Interactive Browser Widget

Open [`demo/index.html`](./demo/index.html) directly in any modern browser (or visit `http://127.0.0.1:3000/` after running `npm run demo`). It runs 100% locally with Web Crypto `SubtleCrypto` HMAC-SHA256 — producing tags byte-identical to Node.js — and lets you inspect active dyadic labels, test epoch-seam boundary double-spend resistance, toggle uniform rejection privacy, and watch expired coarse buckets get pruned live.

### 5. Circom 2.1 Reference Circuits

The [`circuits/`](./circuits/) directory contains the companion zero-knowledge reference circuits from the paper:

- [`circuits/authorization.circom`](./circuits/authorization.circom): Merkle membership (`Membership`), Direct aligned/sliding/dyadic tag emission (`Direct`), and aggregate range-encoded schedule (`Aggregate`).
- [`circuits/dyadic64.circom`](./circuits/dyadic64.circom): Instantiation of `Direct(6, 20, 2)` ($W = 64$, depth $20$, $7$ Poseidon tags).
- [`circuits/stable64.circom`](./circuits/stable64.circom): Stable-lane baseline circuit (`StableLane(20)`).

## Testing

```bash
npm test
```

## Paper & Archival Release

- **PDF:** [`paper/rolling-nullifiers.pdf`](./paper/rolling-nullifiers.pdf)
- **Zenodo Record:** [https://doi.org/10.5281/zenodo.24942406](https://doi.org/10.5281/zenodo.24942406)

## License

[MIT](./LICENSE) &copy; 2026 HMZ-fig
