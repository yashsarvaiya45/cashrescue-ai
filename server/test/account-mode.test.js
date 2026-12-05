import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { assertRuntimeModeAvailable, readEnv } from '../src/config/env.js';

describe('identity foundation account mode safety', () => {
  const localDatabase = 'mongodb://127.0.0.1/cashrescue_ai';
  const required = { ACCOUNT_ORIGIN: 'http://127.0.0.1:5174', SESSION_SECRET: 'r4c-synthetic-secret-for-configuration-tests-only' };

  it('defaults off and preserves public and legacy configurations', () => {
    expect(readEnv({}).ACCOUNT_MODE).toBe(false);
    expect(readEnv({ PUBLIC_DEMO: 'true', HOST: '0.0.0.0' })).toMatchObject({ PUBLIC_DEMO: true, ACCOUNT_MODE: false });
    expect(readEnv({ PUBLIC_DEMO: 'true', NODE_ENV: 'preview' }).PUBLIC_DEMO).toBe(true);
    expect(readEnv({ MONGODB_URI: localDatabase })).toMatchObject({ ACCOUNT_MODE: false, MONGODB_URI: localDatabase });
    for (const mode of ['demo', 'database', 'public-demo']) expect(() => assertRuntimeModeAvailable(mode)).not.toThrow();
  });

  it.each([
    { ACCOUNT_MODE: 'true', PUBLIC_DEMO: 'true', MONGODB_URI: localDatabase },
    { ACCOUNT_MODE: 'true' },
    { ACCOUNT_MODE: 'true', HOST: '0.0.0.0', MONGODB_URI: localDatabase },
    { ACCOUNT_MODE: 'true', HOST: 'example.test', MONGODB_URI: localDatabase },
    { ACCOUNT_MODE: 'yes' },
    { ACCOUNT_MODE: true },
  ])('rejects conflicting, public, missing-database, or malformed account configuration %#', (configuration) => {
    expect(() => readEnv(configuration)).toThrow();
  });

  it('recognizes complete local configuration but refuses an unprepared runtime', () => {
    expect(readEnv({ ...required, ACCOUNT_MODE: 'true', MONGODB_URI: localDatabase })).toMatchObject({ ACCOUNT_MODE: true, HOST: '127.0.0.1' });
    expect(() => assertRuntimeModeAvailable('account')).toThrow(expect.objectContaining({ code: 'ACCOUNT_MODE_NOT_READY' }));
    const repository = { read: vi.fn(), replace: vi.fn() };
    expect(() => createApp({ mode: 'account', repository })).toThrow(expect.objectContaining({ code: 'ACCOUNT_MODE_NOT_READY' }));
    expect(repository.read).not.toHaveBeenCalled();
    expect(repository.replace).not.toHaveBeenCalled();
  });

  it('accepts verified-TLS seed lists and SRV configuration without opening a connection', () => {
    for (const uri of [
      'mongodb://node-a.example:27017,node-b.example:27017/cashrescue_ai?tls=true&authSource=admin&replicaSet=synthetic',
      'mongodb+srv://synthetic.example/cashrescue_ai',
    ]) {
      expect(readEnv({ ...required, ACCOUNT_MODE: 'true', MONGODB_URI: uri }).MONGODB_URI).toBe(uri);
    }
  });

  it.each([
    { SESSION_SECRET: 'short' }, { ACCOUNT_ORIGIN: 'https://public.example' },
    { ACCOUNT_ORIGIN: 'http://127.0.0.1:5174/' },
    { ACCOUNT_ORIGIN: ' http://127.0.0.1:5174 ' },
    { MONGODB_URI: 'mongodb://127.0.0.1/wrong_database' },
    { NODE_ENV: 'production' },
    { MONGODB_URI: 'mongodb://synthetic.mongodb.net/cashrescue_ai' },
    { MONGODB_URI: 'mongodb://synthetic.mongodb.net/cashrescue_ai?tls=true&tlsAllowInvalidCertificates=true' },
    { MONGODB_URI: 'mongodb://synthetic.mongodb.net/cashrescue_ai?tls=true&tlsAllowInvalidHostnames=true' },
    { MONGODB_URI: 'mongodb://synthetic.mongodb.net/cashrescue_ai?tlsInsecure=true' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ])('rejects unsafe or incomplete account startup configuration %#', (patch) => {
    expect(() => readEnv({ ...required, ACCOUNT_MODE: 'true', MONGODB_URI: localDatabase, ...patch })).toThrow();
  });
});
