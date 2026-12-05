import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const startup = vi.hoisted(() => ({
  loadEnvFile: vi.fn(), connectDatabase: vi.fn(), disconnectDatabase: vi.fn(), createServer: vi.fn(),
  runtime: vi.fn(), legacyRepository: vi.fn(), gemini: vi.fn(), configuration: {},
}));

vi.mock('node:process', async (original) => ({ ...await original(), loadEnvFile: startup.loadEnvFile }));
vi.mock('node:http', async (original) => ({ ...await original(), createServer: startup.createServer }));
vi.mock('../src/config/database.js', () => ({
  connectDatabase: startup.connectDatabase, databaseStatus: () => 'disabled', disconnectDatabase: startup.disconnectDatabase,
}));
vi.mock('../src/auth/runtime.js', () => ({ createAccountRuntime: startup.runtime }));
vi.mock('../src/ledger/repository.js', async (original) => ({ ...await original(), createMongoRepository: startup.legacyRepository }));
vi.mock('../src/ai/gemini.js', () => ({ createGeminiProvider: startup.gemini }));
vi.mock('../src/config/env.js', async (original) => {
  const real = await original();
  return { ...real, readEnv: () => real.readEnv(startup.configuration) };
});

let previousExitCode;
let previousSignals;
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  previousExitCode = process.exitCode;
  previousSignals = new Map(['SIGINT', 'SIGTERM'].map((name) => [name, process.listeners(name)]));
  startup.configuration = { ACCOUNT_MODE: 'true', MONGODB_URI: 'mongodb://127.0.0.1/cashrescue_ai' };
  startup.connectDatabase.mockResolvedValue(undefined);
  startup.runtime.mockResolvedValue({ ready: true, router: (_req, _res, next) => next(),
    protect: (_req, _res, next) => next(), createLedgerServiceForUser: vi.fn() });
  startup.createServer.mockReturnValue({ once: vi.fn(), listen: vi.fn(), close: vi.fn() });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.exitCode = previousExitCode;
  for (const [name, listeners] of previousSignals) {
    for (const listener of process.listeners(name)) if (!listeners.includes(listener)) process.removeListener(name, listener);
  }
  vi.restoreAllMocks();
});
function completeConfiguration() {
  Object.assign(startup.configuration, {
    ACCOUNT_ORIGIN: 'http://127.0.0.1:3001', SESSION_SECRET: 'r4c-synthetic-startup-secret-for-tests-only-123456',
  });
}

it('the real startup entry rejects incomplete account configuration before DB or HTTP startup', async () => {
  // loadEnvFile, database, and HTTP constructors are controlled: no secrets,
  // real connections, collections, indexes, or listeners are used in this file.
  await import('../src/index.js');
  expect(startup.loadEnvFile).toHaveBeenCalledOnce();
  expect(startup.connectDatabase).not.toHaveBeenCalled();
  expect(startup.createServer).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(console.error.mock.calls[0][0]).toBe('Invalid server configuration fields: %s.');
  expect(console.error.mock.calls[0][1]).toContain('SESSION_SECRET');
  expect(console.error.mock.calls[0][1]).toContain('ACCOUNT_ORIGIN');
});

it('prepares account storage before listening, avoids the singleton and configures the private provider', async () => {
  completeConfiguration();
  await import('../src/index.js');
  expect(startup.connectDatabase).toHaveBeenCalledOnce();
  expect(startup.runtime).toHaveBeenCalledOnce();
  expect(startup.runtime.mock.calls[0][0]).not.toHaveProperty('bindings');
  expect(startup.createServer).toHaveBeenCalledOnce();
  expect(startup.runtime.mock.invocationCallOrder[0]).toBeLessThan(startup.createServer.mock.invocationCallOrder[0]);
  expect(startup.legacyRepository).not.toHaveBeenCalled();
  expect(startup.gemini).toHaveBeenCalledOnce();
  expect(console.error).not.toHaveBeenCalled();
});

it.each(['connection', 'readiness'])('refuses HTTP startup on account %s failure', async (failure) => {
  completeConfiguration();
  if (failure === 'connection') startup.connectDatabase.mockRejectedValue(new Error('Synthetic private connection detail'));
  else startup.runtime.mockRejectedValue(new Error('Synthetic private index detail'));
  await import('../src/index.js');
  expect(startup.createServer).not.toHaveBeenCalled();
  expect(startup.legacyRepository).not.toHaveBeenCalled();
  if (failure === 'readiness') expect(startup.disconnectDatabase).toHaveBeenCalledOnce();
  expect(process.exitCode).toBe(1);
  expect(console.error.mock.calls).toEqual([['Server startup failed.']]);
});
