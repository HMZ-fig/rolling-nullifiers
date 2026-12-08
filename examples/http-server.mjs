#!/usr/bin/env node
/**
 * Minimal zero-dependency Node.js HTTP server demonstrating @hmz-fig/rolling-nullifiers.
 *
 * Start the server:
 *   npm run demo
 *   # or: PORT=3000 WINDOW_TICKS=10 TICK_MS=1000 QUOTA=2 node examples/http-server.mjs
 *
 * Quick curl tests (key-managed sliding-window quota = 2 per 10 seconds):
 *   curl -i -H "x-api-key: alice" http://127.0.0.1:3000/api/resource
 *   curl -i -H "x-api-key: alice" http://127.0.0.1:3000/api/resource
 *   curl -i -H "x-api-key: alice" http://127.0.0.1:3000/api/resource
 *   # -> 3rd request within 10s returns uniform HTTP 400 "not accepted"
 *
 * Anonymous fixed equality-label mode (server never learns client identity):
 *   TICK=$(node -e "console.log(Math.floor(Date.now()/1000))")
 *   TAGS=$(node bin/rolling-cli.mjs tag --window 10 --tick $TICK --secret my-secret --json | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.headers['x-rolling-tags'])")
 *   curl -i -H "x-rolling-tick: $TICK" -H "x-rolling-tags: $TAGS" http://127.0.0.1:3000/api/resource
 *
 * Interactive widget:
 *   Open http://127.0.0.1:3000/ in any browser (or open demo/index.html directly).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RollingRateLimiter, createHttpMiddleware } from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_HTML_PATH = path.resolve(__dirname, '../demo/index.html');

export function createDemoServer({
  windowTicks = Number(process.env.WINDOW_TICKS ?? 10),
  tickMs = Number(process.env.TICK_MS ?? 1000),
  maxRequests = Number(process.env.QUOTA ?? 2),
  uniformRejection = process.env.UNIFORM_REJECTION !== 'false',
  maxClockSkewTicks = 2,
  hmacSecret = process.env.HMAC_SECRET ?? 'rolling-nullifiers-demo-hmac-secret',
  clock = () => Date.now(),
} = {}) {
  const limiter = new RollingRateLimiter({
    windowTicks,
    tickMs,
    maxRequests,
    scope: 'http-demo',
    uniformRejection: false,
    clock,
  });

  const guard = createHttpMiddleware({
    limiter,
    mode: 'auto',
    uniformRejection,
    maxClockSkewTicks,
    hmacSecret,
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/demo')) {
      if (fs.existsSync(DEMO_HTML_PATH)) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(fs.readFileSync(DEMO_HTML_PATH, 'utf8'));
        return;
      }
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true, tick: limiter.tickFromMs(), windowTicks, tickMs, maxRequests }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/stats') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(limiter.stats(limiter.tickFromMs()), null, 2));
      return;
    }

    if (url.pathname === '/api/resource') {
      guard(req, res, () => {
        const decision = req.rollingNullifier;
        res.statusCode = 202;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            accepted: true,
            tick: decision.tick,
            block: decision.block,
            windowTicks: decision.windowTicks,
            labelCount: decision.labelCount,
          }),
        );
      });
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'NOT_FOUND', endpoints: ['/', '/health', '/stats', '/api/resource'] }));
  });

  return { server, limiter, guard };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  const { server, limiter } = createDemoServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(
      `Rolling Nullifiers demo server listening on http://127.0.0.1:${port} ` +
        `(W=${limiter.windowTicks} ticks x ${limiter.tickMs}ms, quota=${limiter.maxRequests}, labels/req=${limiter.labelCount})`,
    );
  });
}
