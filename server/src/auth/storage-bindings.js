import { z } from 'zod';
import { getOwnerLedgerModel } from '../ledger/owner-repository.js';
import { getUserModel } from './user-model.js';
import { authUnavailable } from './security.js';

// Internal composition only. No HTTP/configuration boundary imports this file.
const defaults = Object.freeze({
  userModel: 'users', sessions: 'auth_sessions', revocations: 'auth_session_revocations',
  rateLimits: 'auth_rate_limits', ownerLedgerModel: 'cashrescueledgers',
});
const suffixes = Object.freeze({
  userModel: 'users', sessions: 'sessions', revocations: 'revocations',
  rateLimits: 'rate_limits', ownerLedgerModel: 'ledgers',
});
const resource = z.custom((value) => value !== null && ['object', 'function'].includes(typeof value));
const bindingsSchema = z.strictObject({
  userModel: resource, sessions: resource, revocations: resource,
  rateLimits: resource, ownerLedgerModel: resource,
});

// Resolves handles and validates the COMPLETE plan without creating collections,
// indexes, records, or another connection. All state below is runtime-local.
export function prepareAuthStorage({ connection, bindings }) {
  const injected = bindings !== undefined;
  const result = injected ? bindingsSchema.safeParse(bindings) : null;
  if ((injected && !result.success) || connection?.readyState !== 1 || connection.name !== 'cashrescue_ai') {
    throw authUnavailable();
  }
  const database = connection.db;
  const client = connection.getClient();
  if (!client || database?.databaseName !== connection.name || database.client !== client) throw authUnavailable();
  const selected = Object.freeze(injected ? result.data : {
    userModel: getUserModel(connection), ownerLedgerModel: getOwnerLedgerModel(connection),
    sessions: database.collection(defaults.sessions), revocations: database.collection(defaults.revocations),
    rateLimits: database.collection(defaults.rateLimits),
  });
  const models = ['userModel', 'ownerLedgerModel'];
  const identities = Object.freeze(Object.fromEntries(Object.entries(selected).map(([role, value]) => {
    const isModel = models.includes(role);
    const wrapper = isModel ? value.collection : null;
    const collection = isModel ? wrapper?.collection : value;
    return [role, Object.freeze({ value, wrapper, collection, schema: isModel ? value.schema : null,
      name: collection?.collectionName })];
  })));
  const names = Object.freeze(Object.fromEntries(Object.entries(identities).map(([role, { name }]) => [role, name])));
  let prefix;
  for (const [role, name] of Object.entries(names)) {
    if (!injected) {
      if (name !== defaults[role]) throw authUnavailable();
    } else {
      const match = typeof name === 'string' && new RegExp(`^(cashrescue_test_r4c_[a-f0-9]{32})_${suffixes[role]}$`).exec(name);
      if (!match || (prefix && prefix !== match[1])) throw authUnavailable();
      prefix = match[1];
    }
  }
  if (new Set(Object.values(names)).size !== 5) throw authUnavailable();

  function assertBindings() {
    if (connection.readyState !== 1 || connection.name !== 'cashrescue_ai'
      || connection.db !== database || connection.getClient() !== client
      || database.databaseName !== connection.name || database.client !== client) throw authUnavailable();
    for (const [role, identity] of Object.entries(identities)) {
      const { name, value, wrapper, schema } = identity;
      // Mongoose refreshes its native Collection handle after an automatic
      // reconnect. Permit a fresh handle only for the same client/namespace.
      const collection = wrapper ? wrapper.collection : identity.collection;
      if (!collection || collection.collectionName !== name || collection.dbName !== connection.name
        || collection.client !== client || collection.db?.client !== client
        || collection.db?.databaseName !== connection.name
        || collection.namespace !== `${connection.name}.${name}`
        || ['createIndex', 'findOne', 'updateOne', 'deleteOne', 'findOneAndUpdate'].some((method) => typeof collection[method] !== 'function')) throw authUnavailable();
      if (wrapper) {
        if (value.db !== connection || value.collection !== wrapper || wrapper.conn !== connection
          || wrapper.name !== name || wrapper.collectionName !== name
          || value.schema !== schema || schema?.options?.autoCreate !== false || schema.options.autoIndex !== false
          || typeof schema.indexes !== 'function' || typeof value.createIndexes !== 'function'
          || (role === 'userModel' ? ['create', 'findById', 'findOne'] : ['findOneAndUpdate', 'findOne', 'updateOne'])
            .some((method) => typeof value[method] !== 'function')) throw authUnavailable();
        const expectedKey = role === 'userModel' ? 'email' : 'ownerId';
        const index = schema.indexes().find(([keys, options]) => Object.keys(keys).length === 1
          && keys[expectedKey] === 1 && options.unique === true);
        if (!index || (role === 'ownerLedgerModel' && index[1].partialFilterExpression?.ownerId?.$type !== 'string')) throw authUnavailable();
      }
    }
  }
  // Validate every resource before the first index operation, not one at a time.
  assertBindings();

  function guardedModel(model) {
    return new Proxy(model, { get(target, property) {
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? (...args) => {
        assertBindings(); return Reflect.apply(value, target, args);
      } : value;
    } });
  }
  function guardedCollection(collection) {
    // The adapters need only these methods. No broad deletion, rename, or drop
    // operations are exposed by this runtime's restricted storage views.
    return Object.freeze(Object.fromEntries(['createIndex', 'findOne', 'updateOne', 'deleteOne', 'findOneAndUpdate']
      .map((method) => [method, (...args) => {
        assertBindings(); return collection[method](...args);
      }])));
  }
  const sessions = guardedCollection(selected.sessions);
  const revocations = guardedCollection(selected.revocations);
  const rateLimits = guardedCollection(selected.rateLimits);
  function clientFor(role, collection) {
    // connect-mongo and the limiter resolve only their captured collection. The
    // native handle still uses the original Mongoose-owned MongoClient.
    const view = Object.freeze({ collection(name) {
      assertBindings();
      if (name !== names[role]) throw authUnavailable();
      return collection;
    } });
    return Object.freeze({ db(name) {
      assertBindings();
      if (name !== connection.name) throw authUnavailable();
      return view;
    } });
  }
  return Object.freeze({
    names, assertBindings, userModel: guardedModel(selected.userModel),
    ownerLedgerModel: guardedModel(selected.ownerLedgerModel), sessions, revocations, rateLimits,
    sessionClient: clientFor('sessions', sessions), rateLimitClient: clientFor('rateLimits', rateLimits),
  });
}
