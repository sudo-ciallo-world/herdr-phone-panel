// Cross-platform launcher for the opt-in deep tests (works with cmd.exe too,
// where `VAR=1 node ...` is not valid).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const result = spawnSync(
  process.execPath,
  ['--test', '--test-timeout=120000', 'test/live-send.test.mjs'],
  {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, HERDR_SEND_VERIFY: '1' },
  },
);
process.exitCode = result.status ?? 1;
