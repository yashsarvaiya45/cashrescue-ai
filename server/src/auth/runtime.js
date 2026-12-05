import MongoStore from 'connect-mongo';
import { readEnv } from '../config/env.js';
import { createOwnerScopedMongoRepository } from '../ledger/owner-repository.js';
import { createUserRepository } from './user-repository.js';
import { ABSOLUTE_MS, authUnavailable, createPersistentAuthLimiter, digestKey } from './security.js';
import { createSessionAuth } from './session-auth.js';
import { prepareAuthStorage } from './storage-bindings.js';
import { createAccountLedgerService } from '../ledger/account-service.js';
import { userIdSchema } from './identity.js';

// Called only after explicit, validated local account-mode startup. Tests inject
// dependencies instead; importing this module does not connect or provision DBs.
export async function createAccountRuntime({ connection, settings, bindings }) {
  if (settings?.ACCOUNT_MODE !== true || settings.PUBLIC_DEMO !== false) throw authUnavailable();
  // Revalidate before even obtaining collection handles or preparing indexes.
  try {
    readEnv({ ...settings, ACCOUNT_MODE: 'true', PUBLIC_DEMO: 'false', PORT: String(settings.PORT ?? 3001) });
  } catch { throw authUnavailable(); }
  if (connection.readyState !== 1 || connection.name !== 'cashrescue_ai') throw authUnavailable();
  const secret = settings.SESSION_SECRET;
  const storage = prepareAuthStorage({ connection, bindings });
  const { userModel: users, ownerLedgerModel: ownerModel, sessions: sessionCollection,
    revocations: revocationCollection, rateLimits: counters } = storage;
  // Explicit readiness barrier. No auto index creation or background error logging.
  await users.createIndexes();
  const ownerIndexesReady = ownerModel.createIndexes();
  await ownerIndexesReady;
  await sessionCollection.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await revocationCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await counters.createIndex({ expire: -1 }, { expireAfterSeconds: 0 });
  await counters.createIndex({ key: 1 }, { unique: true });
  const revocations = {
    async isRevoked(sid) {
      return Boolean(await revocationCollection.findOne({ _id: digestKey(secret, sid), expiresAt: { $gt: new Date() } }));
    },
    async revoke(sid, deadline) {
      await revocationCollection.updateOne({ _id: digestKey(secret, sid) }, {
        $max: { expiresAt: new Date(Math.max(deadline, Date.now() + ABSOLUTE_MS)) },
      }, { upsert: true });
    },
  };
  const store = MongoStore.create({
    client: storage.sessionClient, dbName: connection.name, collectionName: storage.names.sessions,
    autoRemove: 'disabled', touchAfter: 0,
    transformId: (sid) => digestKey(secret, sid),
  });
  await store.collectionP;
  // Only index readiness is shared; owner contexts, services and their financial
  // caches are created afresh for each login/request. Keep R2's contract intact.
  const indexedOwnerModel = new Proxy(ownerModel, { get(target, property) {
    if (property === 'createIndexes') return () => { storage.assertBindings(); return ownerIndexesReady; };
    return Reflect.get(target, property);
  } });
  function ownerRepository(userId) {
    storage.assertBindings();
    const ownerId = userIdSchema.parse(userId);
    return createOwnerScopedMongoRepository({ ownerContext: { ownerId }, connection, model: indexedOwnerModel });
  }
  const authentication = createSessionAuth({
    origin: settings.ACCOUNT_ORIGIN, secret, store, revocations,
    users: createUserRepository({ connection, model: users }),
    limiter: createPersistentAuthLimiter({ client: storage.rateLimitClient, database: connection.name,
      collectionName: storage.names.rateLimits, secret }),
    provisionOwner: async (ownerId) => {
      await ownerRepository(ownerId).initialize();
    },
  });
  return Object.freeze({ ...authentication,
    createLedgerServiceForUser: (userId) => createAccountLedgerService(ownerRepository(userId)),
  });
}
