import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';

// No URI, driver connection, or collection creation: all operations below are
// controlled in-memory doubles with the metadata exposed by MongoDB/Mongoose.
export function databaseDouble() {
  const collections = new Map();
  let unavailable = false;
  const database = { databaseName: 'cashrescue_ai', collection: vi.fn(collection), get client() { return client; } };
  const client = { db: vi.fn((name) => {
    if (name !== database.databaseName) throw new Error('Synthetic unexpected database');
    return database;
  }) };
  const connection = { readyState: 1, name: database.databaseName, db: database, getClient: () => client, models: {} };
  function collection(name) {
    if (collections.has(name)) return collections.get(name);
    const records = new Map();
    const match = (document, filter) => document && Object.entries(filter).every(([key, value]) => {
      const actual = key.split('.').reduce((object, part) => object?.[part], document);
      if (key === '$or') return true;
      if (value?.$gt) return actual > value.$gt;
      return actual === value;
    });
    const check = () => { if (unavailable) throw new Error('Synthetic private driver failure'); };
    const handle = {
      collectionName: name, dbName: database.databaseName, namespace: `${database.databaseName}.${name}`,
      db: database, client, records,
      createIndex: vi.fn(async () => { check(); return 'synthetic-index'; }),
      insertOne: vi.fn(async (document) => {
        check(); records.set(document._id, structuredClone(document)); return { insertedId: document._id };
      }),
      findOne: vi.fn(async (filter) => {
        check();
        const document = [...records.values()].find((candidate) => match(candidate, filter));
        const expiry = document?.expires ?? document?.expiresAt;
        return document && (!expiry || expiry > new Date()) ? structuredClone(document) : null;
      }),
      updateOne: vi.fn(async (filter, update, options = {}) => {
        check();
        const previous = [...records.values()].find((candidate) => match(candidate, filter));
        if (!previous && !options.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        const next = { ...previous, ...structuredClone(update.$set), _id: filter._id };
        for (const [key, value] of Object.entries(update.$max ?? {})) next[key] = previous?.[key] > value ? previous[key] : value;
        for (const [key, value] of Object.entries(update.$inc ?? {})) next[key] = (previous?.[key] ?? 0) + value;
        records.set(filter._id, next);
        return { acknowledged: true, matchedCount: previous ? 1 : 0, modifiedCount: 1, upsertedCount: previous ? 0 : 1 };
      }),
      deleteOne: vi.fn(async ({ _id }) => { check(); return { deletedCount: Number(records.delete(_id)) }; }),
      findOneAndUpdate: vi.fn(async (filter, update) => {
        check();
        if (update.$inc) {
          const prior = records.get(filter.key);
          const document = prior && prior.expire > new Date() ? prior : { ...update.$setOnInsert, points: 0 };
          document.points += update.$inc.points; records.set(filter.key, document);
          return structuredClone(document);
        }
        const prior = [...records.values()].find((candidate) => match(candidate, filter));
        const document = prior ?? structuredClone(update.$setOnInsert);
        records.set(document._id, document); return structuredClone(document);
      }),
    };
    collections.set(name, handle); return handle;
  }
  function model(name, kind) {
    const native = collection(name);
    const index = kind === 'user' ? [{ email: 1 }, { unique: true, name: 'unique_user_email' }]
      : [{ ownerId: 1 }, { unique: true, name: 'unique_ledger_owner', partialFilterExpression: { ownerId: { $type: 'string' } } }];
    const query = (filter) => {
      let selection;
      return { select(value) { selection = value; return this; }, async lean() {
        const record = await native.findOne(filter);
        if (record && selection !== '+passwordHash') delete record.passwordHash;
        return record;
      } };
    };
    return {
      db: connection, collection: { conn: connection, name, collectionName: name, collection: native },
      schema: { options: { autoCreate: false, autoIndex: false }, indexes: () => [index] },
      createIndexes: vi.fn(async () => [await native.createIndex(...index)]),
      create: vi.fn(async (fields) => {
        const record = { _id: randomUUID(), ...fields, status: 'active', authVersion: 0, createdAt: new Date(), updatedAt: new Date() };
        await native.insertOne(record); return record;
      }),
      findById: vi.fn((id) => query({ _id: id })), findOne: vi.fn(query),
      findOneAndUpdate: vi.fn((...args) => ({ lean: () => native.findOneAndUpdate(...args) })),
      updateOne: vi.fn((...args) => native.updateOne(...args)),
    };
  }
  const userModel = model('users', 'user'), ownerLedgerModel = model('cashrescueledgers', 'owner');
  connection.models.CashRescueUser = userModel;
  connection.models.CashRescueOwnerLedger = ownerLedgerModel;
  function isolatedBindings(token = randomUUID().replaceAll('-', '')) {
    const prefix = 'cashrescue_test_r4c_' + token;
    return {
      userModel: model(prefix + '_users', 'user'), ownerLedgerModel: model(prefix + '_ledgers', 'owner'),
      sessions: collection(prefix + '_sessions'), revocations: collection(prefix + '_revocations'),
      rateLimits: collection(prefix + '_rate_limits'),
    };
  }
  return { client, connection, collection, collections, model, userModel, ownerLedgerModel,
    isolatedBindings, fail() { unavailable = true; } };
}
