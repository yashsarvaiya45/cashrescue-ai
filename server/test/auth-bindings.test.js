import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { readEnv } from '../src/config/env.js';
import { digestKey } from '../src/auth/security.js';
import { prepareAuthStorage } from '../src/auth/storage-bindings.js';
import { getUserModel } from '../src/auth/user-model.js';
import { getOwnerLedgerModel } from '../src/ledger/owner-repository.js';
import { hashPassword } from '../src/auth/passwords.js';
import { databaseDouble } from './helpers/auth-storage-double.js';

// Capture the dependencies delivered to the HTTP layer. All storage factories,
// User repository and R2 ledger provisioning below are the real implementations.
vi.mock('../src/auth/session-auth.js', () => ({ createSessionAuth: (dependencies) => dependencies }));
import { createAccountRuntime } from '../src/auth/runtime.js';

const secret = 'r4c2-synthetic-session-secret-for-tests-only-123456789';
const settings = () => readEnv({ ACCOUNT_MODE: 'true', MONGODB_URI: 'mongodb://127.0.0.1/cashrescue_ai',
  ACCOUNT_ORIGIN: 'http://127.0.0.1:3001', SESSION_SECRET: secret });
const start = (db, bindings) => createAccountRuntime({ connection: db.connection, settings: settings(), bindings });
const storeCall = (store, method, ...args) => new Promise((resolve, reject) => {
  store[method](...args, (error, result) => error ? reject(error) : resolve(result));
});
function expectNoWrites(db) {
  for (const collection of db.collections.values()) {
    for (const method of ['createIndex', 'insertOne', 'updateOne', 'deleteOne', 'findOneAndUpdate']) {
      if (collection[method]) expect(collection[method]).not.toHaveBeenCalled();
    }
  }
}

describe('complete internal authentication storage bindings', () => {
  it('uses all five injected resources for indexes, users, sessions, revocation, limits and ledger provisioning', async () => {
    const db = databaseDouble(), bindings = db.isolatedBindings();
    const runtime = await start(db, bindings);
    const passwordHash = await hashPassword('Fictional R4C2 password phrase');
    const user = await runtime.users.create({ email: 'fictional@example.test', passwordHash });
    expect(bindings.userModel.collection.collection.records.has(user.id)).toBe(true);
    await runtime.provisionOwner(user.id);
    await runtime.provisionOwner(user.id);
    const ledgers = bindings.ownerLedgerModel.collection.collection.records;
    expect(ledgers.size).toBe(1);
    expect([...ledgers.values()][0]).toMatchObject({ ownerId: user.id, snapshot: { invoices: [], expenses: [] } });
    await storeCall(runtime.store, 'set', 'synthetic-sid', { cookie: { expires: new Date(Date.now() + 60_000) } });
    expect(bindings.sessions.records.has(digestKey(secret, 'synthetic-sid'))).toBe(true);
    await runtime.revocations.revoke('synthetic-sid', Date.now() + 60_000);
    expect(await runtime.revocations.isRevoked('synthetic-sid')).toBe(true);
    expect(bindings.revocations.records.size).toBe(1);
    await runtime.limiter.credentials('fictional-ip', user.email);
    expect(bindings.rateLimits.records.size).toBe(2);
    expect(runtime.store.options.collectionName).toBe(bindings.sessions.collectionName);
    expect(bindings.userModel.createIndexes).toHaveBeenCalledOnce();
    expect(bindings.ownerLedgerModel.createIndexes).toHaveBeenCalled();
    expect(bindings.sessions.createIndex).toHaveBeenCalledWith({ expires: 1 }, { expireAfterSeconds: 0 });
    expect(bindings.revocations.createIndex).toHaveBeenCalledWith({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    expect(bindings.rateLimits.createIndex.mock.calls).toEqual([
      [{ expire: -1 }, { expireAfterSeconds: 0 }], [{ key: 1 }, { unique: true }],
    ]);
    expect(db.userModel.createIndexes).not.toHaveBeenCalled();
    expect(db.ownerLedgerModel.createIndexes).not.toHaveBeenCalled();
    expect(db.connection.db.collection).not.toHaveBeenCalled();
    for (const name of ['users', 'cashrescueledgers', 'auth_sessions', 'auth_session_revocations', 'auth_rate_limits']) {
      const native = db.collections.get(name);
      if (native) {
        expect(native.records.size).toBe(0);
        expect(native.createIndex).not.toHaveBeenCalled();
      }
    }
  });

  it.each(['userModel', 'sessions', 'revocations', 'rateLimits', 'ownerLedgerModel'])('rejects missing %s before any write', async (key) => {
    const db = databaseDouble(), bindings = db.isolatedBindings(); delete bindings[key];
    await expect(start(db, bindings)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    expectNoWrites(db);
    expect(db.connection.db.collection).not.toHaveBeenCalled();
  });

  it.each(['empty', 'null', 'extra', 'mixed run', 'default collection'])('rejects %s overrides before any write', async (variation) => {
    const db = databaseDouble(); let bindings = db.isolatedBindings();
    if (variation === 'empty') bindings = {};
    if (variation === 'null') bindings = null;
    if (variation === 'extra') bindings.unrecognized = 'unexpected';
    if (variation === 'mixed run') bindings.sessions = db.isolatedBindings().sessions;
    if (variation === 'default collection') bindings.sessions = db.collection('auth_sessions');
    await expect(start(db, bindings)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    expectNoWrites(db);
  });

  it.each(['model connection', 'wrapper connection', 'collection client', 'collection database', 'collection namespace',
    'wrapper name', 'unsafe automatic indexes', 'missing unique index', 'different collection', 'missing index method'])('rejects incorrect %s before indexes', async (variation) => {
    const db = databaseDouble(), bindings = db.isolatedBindings();
    const model = bindings.ownerLedgerModel;
    if (variation === 'model connection') model.db = databaseDouble().connection;
    if (variation === 'wrapper connection') model.collection.conn = databaseDouble().connection;
    if (variation === 'collection client') bindings.sessions.client = {};
    if (variation === 'collection database') bindings.revocations.dbName = 'wrong_database';
    if (variation === 'collection namespace') bindings.rateLimits.namespace = 'cashrescue_ai.auth_rate_limits';
    if (variation === 'wrapper name') model.collection.name = 'cashrescueledgers';
    if (variation === 'unsafe automatic indexes') model.schema.options.autoIndex = true;
    if (variation === 'missing unique index') model.schema.indexes = () => [];
    if (variation === 'different collection') model.collection.collection = db.collection('cashrescueledgers');
    if (variation === 'missing index method') bindings.revocations.createIndex = undefined;
    await expect(start(db, bindings)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    expectNoWrites(db);
  });

  it('isolates concurrent runtimes on the same connection and leaves later production defaults intact', async () => {
    const db = databaseDouble(), a = db.isolatedBindings(), b = db.isolatedBindings();
    const [first, second] = await Promise.all([start(db, a), start(db, b)]);
    const sameOwner = randomUUID();
    await Promise.all([first.provisionOwner(sameOwner), second.provisionOwner(sameOwner)]);
    const firstLedger = [...a.ownerLedgerModel.collection.collection.records.values()][0];
    const secondLedger = [...b.ownerLedgerModel.collection.collection.records.values()][0];
    expect(firstLedger.ownerId).toBe(sameOwner); expect(secondLedger.ownerId).toBe(sameOwner);
    expect(firstLedger._id).not.toBe(secondLedger._id);
    const value = { cookie: { expires: new Date(Date.now() + 60_000) }, csrfToken: 'first-runtime' };
    await storeCall(first.store, 'set', 'same-fictional-sid', value);
    expect(await storeCall(second.store, 'get', 'same-fictional-sid')).toBeNull();
    await first.revocations.revoke('same-fictional-sid', Date.now() + 60_000);
    expect(await second.revocations.isRevoked('same-fictional-sid')).toBe(false);
    for (let i = 0; i < 10; i++) await first.limiter.credentials('fictional-ip', 'fictional@example.test');
    await expect(first.limiter.credentials('fictional-ip', 'fictional@example.test')).rejects.toMatchObject({ code: 'AUTH_RATE_LIMIT' });
    await expect(second.limiter.credentials('fictional-ip', 'fictional@example.test')).resolves.toBeUndefined();
    const production = await start(db);
    expect(production.store.options.collectionName).toBe('auth_sessions');
    await production.provisionOwner(sameOwner);
    expect(db.ownerLedgerModel.collection.collection.records.size).toBe(1);
    expect(db.connection.models.CashRescueOwnerLedger).toBe(db.ownerLedgerModel);
    expect(a.ownerLedgerModel.collection.collection.records.size).toBe(1);
    expect(b.ownerLedgerModel.collection.collection.records.size).toBe(1);
  });

  it('captures a complete set without retaining the caller-mutable bindings object', async () => {
    const db = databaseDouble(), bindings = db.isolatedBindings(), original = { ...bindings };
    const runtime = await start(db, bindings);
    Object.assign(bindings, db.isolatedBindings());
    await runtime.provisionOwner(randomUUID());
    await runtime.revocations.revoke('fictional-sid', Date.now());
    expect(original.ownerLedgerModel.collection.collection.records.size).toBe(1);
    expect(original.revocations.records.size).toBe(1);
    expect(bindings.ownerLedgerModel.collection.collection.records.size).toBe(0);
    expect(bindings.revocations.records.size).toBe(0);
  });

  it('rechecks the complete identity set before later writes and exposes only captured storage', async () => {
    const db = databaseDouble(), bindings = db.isolatedBindings();
    const runtime = await start(db, bindings);
    const view = runtime.store.options.client;
    expect(() => view.db('other_database')).toThrow();
    expect(() => view.db('cashrescue_ai').collection('auth_sessions')).toThrow();
    expect((await runtime.store.collectionP).deleteMany).toBeUndefined();
    expect((await runtime.store.collectionP).drop).toBeUndefined();
    bindings.sessions.collectionName = 'auth_sessions';
    await expect(runtime.provisionOwner(randomUUID())).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    await expect(runtime.users.create({ email: 'fictional@example.test', passwordHash: await hashPassword('Fictional R4C2 password phrase') }))
      .rejects.toMatchObject({ code: 'IDENTITY_STORE_ERROR' });
    await expect(runtime.revocations.revoke('fictional-sid', Date.now())).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    await expect(storeCall(runtime.store, 'set', 'fictional-sid', { cookie: {} })).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    await expect(runtime.limiter.edge('fictional-ip')).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    for (const collection of db.collections.values()) {
      expect(collection.insertOne).not.toHaveBeenCalled();
      expect(collection.updateOne).not.toHaveBeenCalled();
      expect(collection.findOneAndUpdate).not.toHaveBeenCalled();
    }
  });

  it('rejects a default model cache that points to an injected test collection', async () => {
    const db = databaseDouble(), bindings = db.isolatedBindings();
    db.connection.models.CashRescueUser = bindings.userModel;
    await expect(start(db)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    expectNoWrites(db);
  });

  it('does not accept environment-shaped configuration as a collection selection channel', async () => {
    const db = databaseDouble();
    const configured = readEnv({ ACCOUNT_MODE: 'true', ACCOUNT_ORIGIN: 'http://127.0.0.1:3001', SESSION_SECRET: secret,
      MONGODB_URI: 'mongodb://127.0.0.1/cashrescue_ai', AUTH_COLLECTIONS: 'untrusted', SESSION_COLLECTION: 'untrusted' });
    expect(configured).not.toHaveProperty('AUTH_COLLECTIONS');
    expect(configured).not.toHaveProperty('SESSION_COLLECTION');
    const runtime = await createAccountRuntime({ connection: db.connection, settings: { ...configured, bindings: db.isolatedBindings() } });
    expect(runtime.store.options.collectionName).toBe('auth_sessions');
  });

  it('accepts real driver/Mongoose handle metadata without connecting or executing an index', async () => {
    const client = new mongoose.mongo.MongoClient('mongodb://127.0.0.1/cashrescue_ai');
    const connection = mongoose.createConnection(), template = mongoose.createConnection();
    const connect = vi.spyOn(client, 'connect');
    try {
      connection.client = client; connection.db = client.db('cashrescue_ai'); connection.name = 'cashrescue_ai'; connection.readyState = 1;
      const prefix = 'cashrescue_test_r4c_' + randomUUID().replaceAll('-', '');
      const user = connection.model('R4C2User', getUserModel(template).schema.clone(), prefix + '_users');
      const owner = connection.model('R4C2Owner', getOwnerLedgerModel(template).schema.clone(), prefix + '_ledgers');
      const indexes = vi.spyOn(user, 'createIndexes');
      const storage = prepareAuthStorage({ connection, bindings: {
        userModel: user, ownerLedgerModel: owner, sessions: connection.db.collection(prefix + '_sessions'),
        revocations: connection.db.collection(prefix + '_revocations'), rateLimits: connection.db.collection(prefix + '_rate_limits'),
      } });
      expect(storage.names.userModel).toBe(prefix + '_users');
      const previous = user.collection.collection;
      user.collection.onOpen(); // Same refresh Mongoose performs on reconnect.
      expect(user.collection.collection).not.toBe(previous);
      expect(() => storage.assertBindings()).not.toThrow();
      const insert = vi.spyOn(user.collection, 'insertOne').mockImplementation(async (document) => ({
        acknowledged: true, insertedId: document._id,
      }));
      const created = await storage.userModel.create({ email: 'fictional.metadata@example.test',
        passwordHash: await hashPassword('Fictional R4C2 metadata password') });
      expect(created.email).toBe('fictional.metadata@example.test');
      expect(insert).toHaveBeenCalledOnce();
      expect(indexes).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled();
    } finally {
      connection.readyState = 0;
      await connection.destroy(); await template.destroy(); await client.close();
    }
  });
});
