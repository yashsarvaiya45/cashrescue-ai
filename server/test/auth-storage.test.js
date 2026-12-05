import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readEnv } from '../src/config/env.js';
import { ABSOLUTE_MS, createPasswordGate, createPersistentAuthLimiter, digestKey, guardedSessionStore } from '../src/auth/security.js';
import { TEST_SECRET } from './helpers/auth-fixture.js';
import { databaseDouble } from './helpers/auth-storage-double.js';

const models = vi.hoisted(() => ({
  provision: vi.fn(), factory: vi.fn(),
}));
vi.mock('../src/ledger/owner-repository.js', async (original) => ({
  ...await original(),
  createOwnerScopedMongoRepository: models.factory,
}));
// Exercise the real Mongo store and rate-limiter adapters against a controlled
// MongoClient-shaped double. No MongoDB connection or local .env is used.
vi.mock('../src/auth/session-auth.js', () => ({ createSessionAuth: (dependencies) => dependencies }));
import { createAccountRuntime } from '../src/auth/runtime.js';

const settings = () => readEnv({
  ACCOUNT_MODE: 'true', ACCOUNT_ORIGIN: 'http://127.0.0.1:3001', SESSION_SECRET: TEST_SECRET,
  MONGODB_URI: 'mongodb://127.0.0.1/cashrescue_ai',
});
const callbackCall = (store, method, ...args) => new Promise((resolve, reject) => {
  store[method](...args, (error, result) => error ? reject(error) : resolve(result));
});
beforeEach(() => {
  vi.clearAllMocks();
  models.provision.mockResolvedValue({ invoices: [], expenses: [] });
  models.factory.mockImplementation(() => ({ initialize: models.provision }));
});

describe('account runtime storage adapters without a live database', () => {
  it('requires explicit safe configuration and the correct ready database before touching storage', async () => {
    const db = databaseDouble();
    for (const patch of [{ ACCOUNT_MODE: false }, { PUBLIC_DEMO: true }, { SESSION_SECRET: 'short' }]) {
      await expect(createAccountRuntime({ connection: db.connection, settings: { ...settings(), ...patch } })).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    }
    for (const patch of [{ readyState: 0 }, { name: 'wrong_database' }]) {
      await expect(createAccountRuntime({ connection: { ...db.connection, ...patch }, settings: settings() })).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    }
    expect(db.connection.db.collection).not.toHaveBeenCalled();
    expect(db.userModel.createIndexes).not.toHaveBeenCalled();
  });

  it('prepares unique and TTL indexes before returning the reusable connected-client adapters', async () => {
    const db = databaseDouble();
    const runtime = await createAccountRuntime({ connection: db.connection, settings: settings() });
    expect(db.userModel.createIndexes).toHaveBeenCalledOnce();
    expect(db.ownerLedgerModel.createIndexes).toHaveBeenCalledOnce();
    expect(db.collection('auth_sessions').createIndex).toHaveBeenCalledExactlyOnceWith({ expires: 1 }, { expireAfterSeconds: 0 });
    expect(db.collection('auth_session_revocations').createIndex).toHaveBeenCalledExactlyOnceWith({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    expect(db.collection('auth_rate_limits').createIndex.mock.calls).toEqual([
      [{ expire: -1 }, { expireAfterSeconds: 0 }], [{ key: 1 }, { unique: true }],
    ]);
    expect(runtime.store.options.collectionName).toBe('auth_sessions');
    const ownerId = randomUUID();
    await runtime.provisionOwner(ownerId);
    expect(models.factory).toHaveBeenCalledWith({ ownerContext: { ownerId }, connection: db.connection, model: expect.anything() });
    expect(models.factory.mock.calls[0][0].model.collection).toBe(db.ownerLedgerModel.collection);
    expect(models.provision).toHaveBeenCalledOnce();
  });

  it('does not become ready when the unique-index barrier fails', async () => {
    const db = databaseDouble();
    db.userModel.createIndexes.mockRejectedValue(new Error('Synthetic index failure'));
    await expect(createAccountRuntime({ connection: db.connection, settings: settings() })).rejects.toThrow();
    expect(db.client.db).not.toHaveBeenCalled();
    expect(models.factory).not.toHaveBeenCalled();
  });

  it('stores only hashed SID keys, observes expiry, and destroys just the selected session', async () => {
    const db = databaseDouble();
    const { store } = await createAccountRuntime({ connection: db.connection, settings: settings() });
    const sid = 'fictional-session-id';
    const value = { cookie: { expires: new Date(Date.now() + 60_000) }, csrfToken: 'fictional-token' };
    await callbackCall(store, 'set', sid, value);
    const collection = db.collection('auth_sessions');
    expect([...collection.records.keys()]).toEqual([digestKey(TEST_SECRET, sid)]);
    expect(await callbackCall(store, 'get', sid)).toMatchObject({ csrfToken: value.csrfToken });
    collection.records.get(digestKey(TEST_SECRET, sid)).expires = new Date(0);
    expect(await callbackCall(store, 'get', sid)).toBeNull();
    await callbackCall(store, 'destroy', sid);
    expect(collection.deleteOne.mock.calls[0][0]).toEqual({ _id: digestKey(TEST_SECRET, sid) });
    expect(collection.records.size).toBe(0);
  });

  it('persists non-shortening revocation tombstones for the full possible session lifetime', async () => {
    const db = databaseDouble();
    const runtime = await createAccountRuntime({ connection: db.connection, settings: settings() });
    const sid = 'fictional-revoked-session';
    expect(await runtime.revocations.isRevoked(sid)).toBe(false);
    const deadline = Date.now() + ABSOLUTE_MS + 1_000;
    await runtime.revocations.revoke(sid, deadline);
    await runtime.revocations.revoke(sid, 0);
    expect(await runtime.revocations.isRevoked(sid)).toBe(true);
    const collection = db.collection('auth_session_revocations');
    const saved = collection.records.get(digestKey(TEST_SECRET, sid));
    expect(saved.expiresAt.getTime()).toBeGreaterThanOrEqual(deadline);
    const other = await createAccountRuntime({ connection: db.connection, settings: settings() });
    expect(await other.revocations.isRevoked(sid)).toBe(true);
  });

  it('shares atomic account, IP and edge budgets between independently constructed adapters', async () => {
    const db = databaseDouble();
    const options = { client: db.client, database: 'cashrescue_ai', secret: TEST_SECRET };
    const first = createPersistentAuthLimiter(options), second = createPersistentAuthLimiter(options);
    for (let i = 0; i < 10; i++) await first.credentials('fictional-ip-' + i, 'fictional@example.test');
    await expect(second.credentials('different-fictional-ip', 'fictional@example.test')).rejects.toMatchObject({ code: 'AUTH_RATE_LIMIT', retryAfter: expect.any(Number) });
    for (let i = 0; i < 30; i++) await first.credentials('one-fictional-ip', `fictional-${i}@example.test`);
    await expect(second.credentials('one-fictional-ip', 'another@example.test')).rejects.toMatchObject({ code: 'AUTH_RATE_LIMIT' });
    for (let i = 0; i < 120; i++) await first.edge('fictional-edge-ip');
    await expect(second.edge('fictional-edge-ip')).rejects.toMatchObject({ code: 'AUTH_RATE_LIMIT' });
    const collection = db.collection('auth_rate_limits');
    expect(collection.createIndex).not.toHaveBeenCalled(); // Explicit runtime readiness owns indexes.
    expect([...collection.records.keys()].join(' ')).not.toMatch(/fictional|example\.test/);
    expect(collection.findOneAndUpdate.mock.calls[0][1].$inc).toEqual({ points: 1 });
    db.fail();
    await expect(second.edge('another-ip')).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
  });
});

describe('bounded work and fail-closed store wrapping', () => {
  it('rejects excess hash work without queuing and releases capacity after failures', async () => {
    const gate = createPasswordGate(1);
    let release;
    const pending = gate(() => new Promise((resolve) => { release = resolve; }));
    const excess = vi.fn();
    await expect(gate(excess)).rejects.toMatchObject({ code: 'AUTH_BUSY' });
    expect(excess).not.toHaveBeenCalled();
    release('finished'); expect(await pending).toBe('finished');
    await expect(gate(async () => { throw new Error('Synthetic hash failure'); })).rejects.toThrow();
    expect(await gate(async () => 'available')).toBe('available');
  });

  it('rejects revoked saves, sanitizes driver failures, and exposes no broad clear operation', async () => {
    const raw = { get: vi.fn(), set: vi.fn(), destroy: vi.fn(), clear: vi.fn() };
    const revocations = { isRevoked: vi.fn(async () => true) };
    const store = guardedSessionStore(raw, revocations);
    await expect(callbackCall(store, 'set', 'fictional-sid', {})).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(raw.set).not.toHaveBeenCalled();
    expect(store.clear).toBeUndefined();
    for (const method of ['get', 'destroy']) {
      raw[method].mockImplementation(() => { throw new Error('Synthetic secret-like detail'); });
      await expect(callbackCall(store, method, 'fictional-sid')).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', message: 'Authentication is temporarily unavailable.' });
    }
    revocations.isRevoked.mockRejectedValue(new Error('Synthetic revocation failure'));
    await expect(callbackCall(store, 'set', 'fictional-sid', {})).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    revocations.isRevoked.mockResolvedValue(false);
    raw.set.mockImplementation((_sid, _value, cb) => cb(new Error('Synthetic private write failure')));
    await expect(callbackCall(store, 'set', 'fictional-sid', {})).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
  });
});
