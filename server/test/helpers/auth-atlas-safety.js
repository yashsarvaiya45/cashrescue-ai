import { isDeepStrictEqual } from 'node:util';

const suffixes = Object.freeze({ userModel: 'users', sessions: 'sessions', revocations: 'revocations',
  rateLimits: 'rate_limits', ownerLedgerModel: 'ledgers' });
export function authTestNames(token) {
  if (!/^[a-f0-9]{32}$/.test(token)) throw new Error('Invalid test run identifier.');
  return Object.freeze(Object.fromEntries(Object.entries(suffixes)
    .map(([role, suffix]) => [role, `cashrescue_test_r4c_${token}_${suffix}`])));
}
export function sanitizedAtlasError(error) {
  const pending = [error], seen = new Set(), details = [], codes = new Set();
  for (let index = 0; index < pending.length && index < 64; index++) {
    const item = pending[index];
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    details.push(String(item.name ?? '') + ' ' + String(item.message ?? '').slice(0, 4_000));
    if ([13, 18, 48, 11000, 121, 8000].includes(item.code)
      || typeof item.code === 'string' && /^(ERR_(SSL|TLS)_[A-Z0-9_]+|[A-Z_]*CERT[A-Z_]*|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)$/.test(item.code)) codes.add(item.code);
    pending.push(item.cause, item.reason, item.error);
    if (item.servers instanceof Map) pending.push(...item.servers.values());
    if (Array.isArray(item.errors)) pending.push(...item.errors);
  }
  const detail = details.join(' ');
  const category = error?.name === 'AssertionError' ? 'assertion_failed'
    : /TLS|SSL|certificate/i.test(detail) ? 'tls'
    : /auth|bad auth|permission/i.test(detail) ? 'authentication_or_permissions'
    : /ENOTFOUND|querySrv|queryTxt|getaddrinfo/i.test(detail) ? 'dns'
    : /Network|ServerSelection|Timeout|ECONN|ETIMEDOUT/i.test(detail) ? 'network_or_timeout'
    : 'safety_or_operation_failed';
  const code = codes.size ? [...codes].join(',') : 'redacted';
  // Deliberately omit the original error, cause, stack, payload and key values.
  return new Error(`Atlas auth verification: ${category} (code ${code}). Provider details suppressed.`);
}
export function allowedAuthCommand({ databaseName, commandName, command }, names) {
  const allowed = new Set(Object.values(names));
  const collectionCommands = new Set(['find', 'insert', 'update', 'delete', 'create', 'createIndexes',
    'listIndexes', 'drop', 'findAndModify', 'aggregate', 'count', 'distinct', 'killCursors']);
  if (commandName === 'listCollections') return databaseName === 'cashrescue_ai' && allowed.has(command.filter?.name);
  if (commandName === 'getMore') return databaseName === 'cashrescue_ai' && allowed.has(command.collection);
  if (collectionCommands.has(commandName)) return databaseName === 'cashrescue_ai' && allowed.has(command[commandName]);
  return ['ping', 'connectionStatus', 'endSessions', 'hello', 'isMaster', 'saslStart', 'saslContinue',
    'authenticate', 'getnonce'].includes(commandName);
}

export function createAuthCollectionOwnership({ token, marker, database, assertBindings, assertAudit }) {
  const names = authTestNames(token), created = new Map(), removed = new Set();
  function db() {
    assertBindings(); assertAudit();
    const current = database();
    if (current.databaseName !== 'cashrescue_ai') throw new Error('Wrong cleanup database.');
    return current;
  }
  function nameFor(role) {
    if (!Object.hasOwn(names, role)) throw new Error('Unknown isolated resource.');
    return names[role];
  }
  function validator(role) {
    const properties = role === 'userModel'
      ? { _id: { bsonType: 'string' }, email: { bsonType: 'string', pattern: `^[a-z0-9_.-]+\\.${token}@example\\.test$` } }
      : role === 'ownerLedgerModel' ? { _id: { bsonType: 'string' }, ownerId: { bsonType: 'string' } }
        : role === 'rateLimits' ? { key: { bsonType: 'string', pattern: '^auth_(edge|ip|account):[a-f0-9]{64}$' } }
          : { _id: { bsonType: 'string', pattern: '^[a-f0-9]{64}$' } };
    return { $jsonSchema: { bsonType: 'object', description: `${marker}:${role}`,
      required: role === 'userModel' ? ['_id', 'email', 'passwordHash']
        : role === 'ownerLedgerModel' ? ['_id', 'ownerId', 'snapshot']
          : role === 'rateLimits' ? ['_id', 'key', 'points', 'expire']
            : role === 'sessions' ? ['_id', 'session', 'expires'] : ['_id', 'expiresAt'], properties } };
  }
  async function metadata(role) {
    return db().listCollections({ name: nameFor(role) }, { nameOnly: false }).next();
  }
  async function verify(role) {
    const owned = created.get(role), info = await metadata(role);
    if (!owned?.uuid || !info || info.name !== nameFor(role)
      || info.info?.uuid?.toString('hex') !== owned.uuid
      || !isDeepStrictEqual(info.options?.validator, owned.validator)
      || info.options.validationLevel !== 'strict' || info.options.validationAction !== 'error') {
      throw new Error('Collection ownership mismatch; write or cleanup refused.');
    }
  }
  async function verifyAll() { for (const role of created.keys()) await verify(role); }
  async function checkAbsent() {
    for (const role of Object.keys(names)) if (await metadata(role)) throw new Error('Test namespace already exists; creation refused.');
  }
  return Object.freeze({
    names, metadata, verify, verifyAll, checkAbsent,
    get createdCount() { return created.size; },
    get removedNames() { return [...removed]; },
    get pendingNames() { return [...created.keys()].map((role) => names[role]); },
    async createAll() {
      // Check ALL five names before the first write, then recheck each creation.
      await checkAbsent();
      for (const role of Object.keys(names)) {
        if (await metadata(role)) throw new Error('Concurrent namespace collision; creation refused.');
        const rule = validator(role);
        await db().createCollection(nameFor(role), { validator: rule, validationLevel: 'strict', validationAction: 'error' });
        // Track successful creation even if metadata retrieval subsequently fails.
        const record = { validator: rule, uuid: null }; created.set(role, record);
        record.uuid = (await metadata(role))?.info?.uuid?.toString('hex');
        await verify(role);
      }
      await verifyAll();
    },
    async cleanup(validateRecords) {
      await verifyAll();
      const rows = new Map();
      for (const role of created.keys()) rows.set(role, await db().collection(nameFor(role)).find({}).toArray());
      if (!validateRecords(rows)) throw new Error('Unexpected record ownership; all cleanup refused.');
      let deleted = 0;
      for (const role of ['sessions', 'revocations', 'rateLimits', 'ownerLedgerModel', 'userModel']) {
        if (!created.has(role)) continue;
        for (const record of rows.get(role)) {
          await verify(role);
          const extra = role === 'userModel' ? { email: record.email }
            : role === 'ownerLedgerModel' ? { ownerId: record.ownerId }
              : role === 'sessions' ? { session: record.session }
                : role === 'rateLimits' ? { key: record.key } : { expiresAt: record.expiresAt };
          const result = await db().collection(nameFor(role)).deleteOne({ _id: record._id, ...extra });
          const expiration = record.expires ?? record.expiresAt ?? record.expire;
          if (result.deletedCount !== 1 && !(expiration instanceof Date && expiration <= new Date()
            && await db().collection(nameFor(role)).findOne({ _id: record._id }) === null)) throw new Error('Exact test record deletion failed.');
          deleted += result.deletedCount;
        }
        await verify(role);
        if (await db().collection(nameFor(role)).countDocuments({}) !== 0) throw new Error('Nonempty collection; removal refused.');
        await db().dropCollection(nameFor(role));
        if (await metadata(role)) throw new Error('Test collection removal was not confirmed.');
        created.delete(role); removed.add(nameFor(role));
      }
      for (const role of Object.keys(names)) if (await metadata(role)) throw new Error('Cleanup verification found a remaining collection.');
      return { deletedRecords: deleted, removedCollections: removed.size };
    },
  });
}
