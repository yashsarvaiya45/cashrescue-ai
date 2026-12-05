import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const child = spawn(process.execPath, [vitest, 'run', 'test/owner.mongo.integration.test.js', '--cache=false'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  env: { ...process.env, CASHRESCUE_RUN_MONGO_TESTS: '1' },
  stdio: 'inherit', windowsHide: true,
});
child.once('error', () => { console.error('Mongo integration runner could not start.'); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
