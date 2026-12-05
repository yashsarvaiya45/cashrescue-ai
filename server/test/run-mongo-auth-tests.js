import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const child = spawn(process.execPath, [vitest, 'run', 'test/auth.mongo.integration.test.js', '--cache=false', '--bail=1'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), windowsHide: true, stdio: 'inherit',
  env: { ...process.env, CASHRESCUE_RUN_MONGO_AUTH_TESTS: '1', CASHRESCUE_RUN_MONGO_TESTS: '0', DEBUG: '',
    MONGODB_LOG_ALL: 'off', MONGODB_LOG_COMMAND: 'off', MONGODB_LOG_CONNECTION: 'off',
    MONGODB_LOG_TOPOLOGY: 'off', MONGODB_LOG_SERVER_SELECTION: 'off' },
});
child.once('error', () => { console.error('Isolated auth test runner could not start.'); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
