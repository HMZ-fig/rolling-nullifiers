import { readFileSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { buildBn128 } from 'ffjavascript';
import { RelayService } from '../src/relay_service.mjs';
import { relayConfig } from './support.mjs';

const setup = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const localTls = {
  key: readFileSync(join(setup.tlsDirectory, 'localhost-key.pem')),
  cert: readFileSync(join(setup.tlsDirectory, 'localhost-cert.pem')),
};
let tick = setup.tick;
let interruption = setup.interruption;
const observations = [];
let serial = Promise.resolve();
globalThis.curve_bn128 = await buildBn128(true);

const relay = new RelayService(relayConfig({ ...setup, tls: localTls, clock: () => tick,
  audit: observation => observations.push(observation),
  fault(point, entry) {
    if (point !== interruption || (['partial', 'synced'].includes(point) && !(entry.kind === 'packet' && entry.accepted))) {
      return;
    }
    writeSync(1, 'interrupt at ' + point + '\n');
    process.kill(process.pid, 'SIGKILL');
  } }));
const port = await relay.start();
process.send({ ready: true, port, startup: relay.inspect().startup });

function storage() {
  const sizes = {};
  for (const file of ['events.wal', 'snapshot.json', 'public_feed.ndjson']) {
    try { sizes[file] = statSync(join(setup.directory, file)).size; }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      sizes[file] = 0;
    }
  }
  return sizes;
}

process.on('message', message => {
  serial = serial.then(async () => {
    switch (message.type) {
      case 'tick':
        tick = message.tick;
        break;
      case 'rotate':
        return relay.rotate(BigInt(message.root), message.options);
      case 'observe':
        return { state: relay.inspect(), observations: observations.splice(0), storage: storage(),
          rss: process.memoryUsage().rss };
      case 'arm':
        interruption = message.interruption;
        break;
      case 'close':
        await relay.close();
        break;
      default: throw new Error('unknown relay command');
    }
    return {};
  }).then(value => {
    process.send({ id: message.id, value }, () => {
      if (message.type === 'close') process.disconnect();
    });
  }, error => {
    process.send({ id: message.id, error: error.stack });
  });
});
