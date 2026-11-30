import { execFileSync } from 'node:child_process';
import {
  copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const transcript = join(root, 'repro', 'pot17-dev-complete.ptau');
if ((statSync(transcript, { throwIfNoEntry: false })?.size ?? 0) < 1024) {
  throw new Error('The Phase 1 transcript is missing. Run git lfs pull from the repository root.');
}

// The sealed verifier resolves its read-only pins from the historic workspace root.
const scratch = realpathSync(mkdtempSync(join(root, '.repro-')));
if (dirname(scratch) !== root) {
  throw new Error('Expected the verification workspace inside the repository.');
}

try {
  const project = join(scratch, 'research', 'rolling-nullifiers');
  const systemSource = join(root, 'v4-pets-accept', 'system');
  const runtimeCache = join(systemSource, 'run-cache');
  const system = join(project, 'v4-pets-accept', 'system');
  cpSync(systemSource, system, {
    recursive: true,
    filter: (path) => path !== runtimeCache,
  });
  cpSync(join(root, 'v2-pets-upgrade'), join(project, 'v2-pets-upgrade'), { recursive: true });
  const temporaryInputs = join(scratch, 'tmp');
  mkdirSync(temporaryInputs);
  copyFileSync(transcript, join(temporaryInputs, 'pot17-dev-complete.ptau'));
  execFileSync(process.execPath, [join(system, 'verify_integrity.mjs')], {
    cwd: system,
    stdio: 'inherit',
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
