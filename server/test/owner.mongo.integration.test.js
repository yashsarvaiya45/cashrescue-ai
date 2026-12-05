import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readEnv } from '../src/config/env.js';
import { createOwnerScopedMongoRepository, getOwnerLedgerModel } from '../src/ledger/owner-repository.js';
import { createLedgerService } from '../src/ledger/service.js';

// Ordinary npm test never loads .env or opens a live database connection.
const enabled = process.env.CASHRESCUE_RUN_MONGO_TESTS === '1';

describe.skipIf(!enabled)('real Mongo owner repository (explicit opt-in)', () => {
  const token = randomUUID().replaceAll('-', '');
  const collectionName = 'cashrescue_test_r3d_' + token;
  const ownerIds = ['a', 'b', 'race'].map((label) => 'r3d_' + token + '_owner_' + label);
  const validator = { ownerId: { $in: ownerIds } };
  const databaseName = 'cashrescue_ai';
  let uri, connection, model, schema, a, b, collectionUuid;
  let createdByRun = false;
  let unexpectedNamespace = false;
  let indexVerified = false;

  function sanitized(error) {
    const text = String(error?.name ?? '') + ' ' + String(error?.message ?? '');
    const category = /auth|bad auth/i.test(text) ? 'authentication_or_permissions'
      : /TLS|SSL|certificate/i.test(text) ? 'tls'
      : /ENOTFOUND|querySrv|queryTxt|getaddrinfo/i.test(text) ? 'dns'
      : /Network|ServerSelection|Timeout|ECONN|ETIMEDOUT/i.test(text) ? 'network_or_timeout'
      : 'operation_failed';
    const code = [13, 18, 48, 11000, 121, 8000].includes(error?.code) ? error.code : 'redacted';
    return new Error('Mongo integration ' + category + ' (code ' + code + '). Raw provider details suppressed.');
  }

  function assertBinding() {
    if (!/^cashrescue_test_r3d_[a-f0-9]{32}$/.test(collectionName)
      || connection.name !== databaseName || model.db !== connection
      || model.collection.name !== collectionName
      || model.collection.collectionName !== collectionName
      || model.schema.options.autoIndex !== false || model.schema.options.autoCreate !== false) {
      throw new Error('Unsafe test collection binding; no repository operation allowed.');
    }
  }

  async function metadata() {
    return connection.db.listCollections({ name: collectionName }, { nameOnly: false }).next();
  }

  async function verifyOwnership() {
    assertBinding();
    const info = await metadata();
    if (!createdByRun || !info || !collectionUuid
      || info.info?.uuid?.toString('hex') !== collectionUuid
      || JSON.stringify(info.options?.validator) !== JSON.stringify(validator)) {
      throw new Error('Collection ownership verification failed; cleanup refused.');
    }
  }

  function bind() {
    model = connection.model('R3D_' + token, schema.clone(), collectionName);
    assertBinding();
    const repository = (ownerId) => createOwnerScopedMongoRepository({ ownerContext: { ownerId }, connection, model });
    a = repository(ownerIds[0]);
    b = repository(ownerIds[1]);
    return repository;
  }

  async function connect() {
    connection = mongoose.createConnection(uri, {
      serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, socketTimeoutMS: 10000,
      maxPoolSize: 4, minPoolSize: 0, autoIndex: false, autoCreate: false, bufferCommands: false,
      tls: true, tlsAllowInvalidCertificates: false, tlsAllowInvalidHostnames: false,
      monitorCommands: true, appName: 'cashrescue-r3d-isolated-tests',
    });
    connection.on('error', () => {});
    await connection.asPromise();
    connection.getClient().on('commandStarted', ({ commandName, command }) => {
      if (['find', 'insert', 'update', 'delete', 'create', 'createIndexes', 'listIndexes', 'drop'].includes(commandName)
        && command[commandName] !== collectionName) unexpectedNamespace = true;
    });
    return bind();
  }

  function next(ledger, name = 'Synthetic R3D business') {
    return { ...structuredClone(ledger), revision: randomUUID(), business: { ...ledger.business, name } };
  }

  async function rejected(operation, expectedCode) {
    let received = 'unexpected_success';
    try { await operation(); } catch (error) {
      received = typeof expectedCode === 'number' ? error.code : error.code ?? error.name;
    }
    expect(received).toBe(expectedCode);
  }

  function liveTest(name, operation) {
    it(name, async () => {
      try { assertBinding(); await operation(); }
      catch (error) { throw error.name === 'AssertionError' ? error : sanitized(error); }
    }, 20000);
  }

  beforeAll(async () => {
    try {
      const local = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
      if (process.env.MONGODB_URI && process.env.MONGODB_URI !== local.MONGODB_URI) {
        throw new Error('Inherited URI mismatch.');
      }
      uri = readEnv({ ...local, ...process.env }).MONGODB_URI;
      const options = new mongoose.mongo.MongoClient(uri).options;
      if (!uri.startsWith('mongodb://') || options.dbName !== databaseName
        || options.credentials?.username !== 'cashrescue_app'
        || !options.hosts.every(({ host }) => /(?:^|\.)mongodb\.net$/i.test(host))
        || options.tls !== true || options.tlsAllowInvalidCertificates || options.tlsAllowInvalidHostnames
        || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Unsafe integration configuration.');

      // Compile ONLY on a disconnected connection to obtain the real schema.
      // No model bound to the application collection is compiled on a live connection.
      schema = getOwnerLedgerModel(mongoose.createConnection()).schema;
      await connect();
      const status = await connection.db.command({ connectionStatus: 1, showPrivileges: true }, { maxTimeMS: 3000 });
      const auth = status.authInfo ?? status.authinfo;
      const roles = auth?.authenticatedUserRoles ?? [];
      const users = auth?.authenticatedUsers ?? [];
      const privileges = auth?.authenticatedUserPrivileges;
      if (users.length !== 1 || users[0].user !== 'cashrescue_app'
        || roles.length !== 1 || roles[0].role !== 'readWrite' || roles[0].db !== databaseName
        || !Array.isArray(privileges) || privileges.some(({ resource }) => resource?.cluster === true
          || resource?.anyResource === true || (Object.hasOwn(resource ?? {}, 'db') && resource.db !== databaseName))) {
        throw new Error('Dedicated account permission verification failed.');
      }
      // Explicit creation is exclusive: an existing namespace aborts, never reuses it.
      assertBinding();
      if (await metadata()) throw new Error('Test namespace already exists; refusing to reuse it.');
      await connection.db.createCollection(collectionName, { validator });
      createdByRun = true;
      collectionUuid = (await metadata())?.info?.uuid?.toString('hex');
      await verifyOwnership();
      console.log('R3D isolated collection: ' + collectionName);
      await Promise.all([a.initialize(), b.initialize()]);
    } catch (error) { throw sanitized(error); }
  }, 30000);

  afterAll(async () => {
    try {
      if (createdByRun) {
        if (connection.readyState !== 1) await connect();
        await verifyOwnership();
        const records = await model.collection.find({}, { projection: { _id: 1, ownerId: 1 } }).toArray();
        if (records.some(({ _id, ownerId }) => !ownerIds.includes(ownerId)
          || typeof _id !== 'string' || !/^[a-f0-9-]{36}$/.test(_id))) {
          throw new Error('Unexpected record ownership; cleanup refused.');
        }
        for (const { _id, ownerId } of records) {
          const result = await model.collection.deleteOne({ _id, ownerId });
          if (result.deletedCount !== 1) throw new Error('Exact record cleanup failed.');
        }
        await verifyOwnership();
        if (await model.collection.countDocuments({}) !== 0) throw new Error('Collection is not empty; removal refused.');
        // Narrow resource cleanup: exact generated namespace, same UUID, verified
        // run-only validator, and already empty. No dropDatabase/deleteMany used.
        await connection.db.dropCollection(collectionName);
        if (await metadata()) throw new Error('Temporary collection removal was not confirmed.');
        console.log('R3D cleanup verified: ' + records.length + ' synthetic ledgers removed; exact empty test collection and its indexes removed.');
        console.log('R3D namespace audit: ' + (unexpectedNamespace ? 'FAILED' : 'passed') + '; real unique index: ' + (indexVerified ? 'verified' : 'not_verified'));
        expect(unexpectedNamespace).toBe(false);
      }
    } catch (error) { throw sanitized(error); }
    finally {
      if (connection) {
        try {
          await connection.close();
          if (connection.readyState !== 0) throw new Error('Connection did not close.');
          console.log('R3D database connection closed.');
        } catch (error) { throw sanitized(error); }
      }
    }
  }, 30000);

  liveTest('A: owners have independent persistent invoices and forecasts', async () => {
    const serviceA = createLedgerService(a, 'database');
    const serviceB = createLedgerService(b, 'database');
    const initialA = await a.read();
    const initialB = await b.read();
    expect(initialA.business.id).not.toBe(initialB.business.id);
    const invoice = {
      invoiceNumber: 'R3D-FICTIONAL-001', customerName: 'Fictional Paper Finch',
      issueDate: initialA.business.forecastStartDate, dueDate: initialA.business.forecastStartDate,
      amountPaise: 12_500_025, receivedPaise: 25, status: 'open',
    };
    const saved = await serviceA.saveRecord('invoices', null, invoice, initialA.revision);
    expect(saved.record.outstandingBalancePaise).toBe(12_500_000);
    expect((await serviceA.analysis()).baseline.days[0].incomingPaise).toBe(12_500_000);
    expect((await serviceB.records('invoices')).invoices).toEqual([]);
    expect(await b.read()).toEqual(initialB);
  });

  for (const [label, attacker, victim] of [['B', () => a, () => b], ['C', () => b, () => a]]) {
    liveTest(label + ': foreign ledger reads and replacements are denied', async () => {
      const own = await attacker().read();
      const foreign = await victim().read();
      await rejected(() => attacker().read(foreign.business.id), 'OWNERSHIP_DENIED');
      await rejected(() => attacker().replace(own.revision, next(foreign)), 'OWNERSHIP_DENIED');
      expect(await victim().read()).toEqual(foreign);
    });
  }

  liveTest('D: real partial unique index rejects a duplicate owner with E11000', async () => {
    const indexes = await model.collection.listIndexes().toArray();
    const index = indexes.find(({ name }) => name === 'unique_ledger_owner');
    expect(index).toMatchObject({ key: { ownerId: 1 }, unique: true, partialFilterExpression: { ownerId: { $type: 'string' } } });
    const current = await a.read();
    const duplicate = next(current);
    duplicate.business.id = randomUUID();
    duplicate.invoices = [];
    await rejected(() => model.collection.insertOne({ _id: duplicate.business.id, ownerId: ownerIds[0], snapshot: duplicate }), 11000);
    expect(await model.collection.countDocuments({ ownerId: ownerIds[0] })).toBe(1);
    indexVerified = true;
  });

  liveTest('E: exact ledger persists across disconnect and reconnect', async () => {
    const before = await a.read();
    await connection.close();
    await connect();
    await verifyOwnership();
    expect(await a.read()).toEqual(before);
  });

  liveTest('F: missing expected revision is rejected without writing', async () => {
    const before = await a.read();
    await rejected(() => a.replace(undefined, next(before)), 'REVISION_REQUIRED');
    await rejected(() => createLedgerService(a, 'database').updateSettings({ name: 'Fictional change' }), 'ZodError');
    expect(await a.read()).toEqual(before);
  });

  liveTest('G: stale revisions cannot overwrite a newer ledger', async () => {
    const before = await a.read();
    const updated = next(before, 'Fictional current revision');
    await a.replace(before.revision, updated);
    await rejected(() => a.replace(before.revision, next(before)), 'STALE_LEDGER');
    expect(await a.read()).toEqual(updated);
  });

  liveTest('H: forced concurrent CAS writes have exactly one winner', async () => {
    const before = await a.read();
    let arrivals = 0;
    let release;
    const barrier = new Promise((resolve) => { release = resolve; });
    let atomicUpdates = 0;
    // Gate only the two preflight reads. Both see the old server revision;
    // both subsequent updateOne calls execute against the real Atlas collection.
    const gatedModel = {
      createIndexes: () => model.createIndexes(),
      findOne: (filter) => ({ lean: async () => {
        const record = await model.findOne(filter).lean();
        if (Object.keys(filter).length === 1 && ++arrivals <= 2) {
          if (arrivals === 2) release();
          await barrier;
        }
        return record;
      } }),
      updateOne: (...args) => { atomicUpdates += 1; return model.updateOne(...args); },
    };
    const writer = () => createOwnerScopedMongoRepository({ ownerContext: { ownerId: ownerIds[0] }, connection, model: gatedModel });
    const proposals = [next(before, 'Fictional writer one'), next(before, 'Fictional writer two')];
    const results = await Promise.all(proposals.map(async (proposal) => {
      try { await writer().replace(before.revision, proposal); return 'success'; }
      catch (error) { if (error.code === 'STALE_LEDGER') return 'STALE_LEDGER'; throw error; }
    }));
    expect(results.toSorted()).toEqual(['STALE_LEDGER', 'success']);
    expect(atomicUpdates).toBe(2);
    expect(await a.read()).toEqual(proposals[results.indexOf('success')]);
  });

  liveTest('I: forged fields and owner reassignment cannot change stored ownership', async () => {
    const before = await a.read();
    await rejected(() => a.replace(before.revision, { ...next(before), ownerId: ownerIds[1] }), 'ZodError');
    const context = { ownerId: ownerIds[0] };
    const captured = createOwnerScopedMongoRepository({ ownerContext: context, connection, model });
    context.ownerId = ownerIds[1];
    expect(await captured.read()).toEqual(before);
    let immutableRejected = false;
    try {
      const result = await model.updateOne({ _id: before.business.id, ownerId: ownerIds[0] }, { $set: { ownerId: ownerIds[1] } });
      // An update containing only stripped immutable fields is a Mongoose
      // no-op: { acknowledged: false }, with no modifiedCount or server write.
      immutableRejected = result.acknowledged === false || result.modifiedCount === 0;
    } catch (error) { immutableRejected = error.name === 'StrictModeError'; }
    expect(immutableRejected).toBe(true);
    expect((await model.collection.findOne({ _id: before.business.id })).ownerId).toBe(ownerIds[0]);
    expect(await a.read()).toEqual(before);
  });

  liveTest('concurrent initialization still creates one ledger for a new owner', async () => {
    const repositories = Array.from({ length: 3 }, () => createOwnerScopedMongoRepository({ ownerContext: { ownerId: ownerIds[2] }, connection, model }));
    const ledgers = await Promise.all(repositories.map((repository) => repository.initialize()));
    expect(new Set(ledgers.map(({ business }) => business.id)).size).toBe(1);
    expect(await model.collection.countDocuments({ ownerId: ownerIds[2] })).toBe(1);
  });
});
