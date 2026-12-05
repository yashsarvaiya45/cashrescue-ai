import { describe, expect, it, vi } from 'vitest';
import { allowedAuthCommand, authTestNames, createAuthCollectionOwnership, sanitizedAtlasError } from './helpers/auth-atlas-safety.js';

const token = 'a'.repeat(32), names = authTestNames(token);
function fixture() {
  const metadata = new Map(), rows = new Map(), operations = [];
  const database = {
    databaseName: 'cashrescue_ai',
    listCollections: vi.fn(({ name }) => ({ next: async () => metadata.get(name) ?? null })),
    createCollection: vi.fn(async (name, options) => {
      metadata.set(name, { name, info: { uuid: Buffer.from(name) }, options: structuredClone(options) });
      rows.set(name, new Map());
    }),
    collection(name) {
      return { find: () => ({ toArray: async () => [...rows.get(name).values()] }),
        deleteOne: async (filter) => {
          operations.push(['delete', name, filter]);
          return { deletedCount: Number(rows.get(name).delete(filter._id)) };
        }, countDocuments: async () => rows.get(name).size,
      };
    },
    dropCollection: vi.fn(async (name) => { operations.push(['drop', name]); metadata.delete(name); rows.delete(name); }),
  };
  const assertBindings = vi.fn(), assertAudit = vi.fn();
  const ownership = createAuthCollectionOwnership({ token, marker: 'synthetic-run-proof', database: () => database, assertBindings, assertAudit });
  return { database, metadata, rows, operations, ownership, assertBindings };
}
describe('Atlas auth harness safety without a connection', () => {
  it('checks all five namespaces before the first creation and refuses a collision', async () => {
    const f = fixture(); f.metadata.set(names.ownerLedgerModel, { name: names.ownerLedgerModel });
    await expect(f.ownership.createAll()).rejects.toThrow();
    expect(f.database.listCollections).toHaveBeenCalledTimes(5);
    expect(f.database.createCollection).not.toHaveBeenCalled();
    expect(f.ownership.createdCount).toBe(0);
  });
  it('requires successful complete binding preflight before any creation', async () => {
    const f = fixture(); f.assertBindings.mockImplementation(() => { throw new Error('Synthetic invalid binding'); });
    await expect(f.ownership.createAll()).rejects.toThrow();
    expect(f.database.createCollection).not.toHaveBeenCalled();
  });
  it.each(['UUID', 'validator'])('refuses all destructive cleanup on %s mismatch', async (kind) => {
    const f = fixture(); await f.ownership.createAll();
    const metadata = f.metadata.get(names.ownerLedgerModel);
    if (kind === 'UUID') metadata.info.uuid = Buffer.from('different-resource');
    else metadata.options.validator.$jsonSchema.description = 'different-owner';
    await expect(f.ownership.cleanup(() => true)).rejects.toThrow();
    expect(f.operations).toEqual([]);
  });
  it('refuses record deletion when the run-ownership inspection fails', async () => {
    const f = fixture(); await f.ownership.createAll();
    await expect(f.ownership.cleanup(() => false)).rejects.toThrow();
    expect(f.operations).toEqual([]);
  });
  it('deletes exact owned records, removes only verified empty collections and confirms absence', async () => {
    const f = fixture(); await f.ownership.createAll();
    f.rows.get(names.userModel).set('synthetic-id', { _id: 'synthetic-id', email: 'fictional@example.test' });
    const result = await f.ownership.cleanup(() => true);
    expect(result).toEqual({ deletedRecords: 1, removedCollections: 5 });
    expect(f.operations.find(([type]) => type === 'delete')).toEqual(['delete', names.userModel, { _id: 'synthetic-id', email: 'fictional@example.test' }]);
    expect(f.operations.every(([, name]) => Object.values(names).includes(name))).toBe(true);
    expect(f.metadata.size).toBe(0); expect(f.ownership.createdCount).toBe(0);
    expect(f.database.listCollections.mock.calls.every(([filter]) => Object.values(names).includes(filter.name))).toBe(true);
  });
  it('audits collection and metadata commands without permitting application namespaces', () => {
    const event = (commandName, command, databaseName = 'cashrescue_ai') => ({ commandName, command, databaseName });
    expect(allowedAuthCommand(event('update', { update: names.sessions }), names)).toBe(true);
    expect(allowedAuthCommand(event('update', { update: 'auth_sessions' }), names)).toBe(false);
    expect(allowedAuthCommand(event('find', { find: names.userModel }, 'admin'), names)).toBe(false);
    expect(allowedAuthCommand(event('listCollections', { filter: { name: names.userModel } }), names)).toBe(true);
    expect(allowedAuthCommand(event('listCollections', {}), names)).toBe(false);
    expect(allowedAuthCommand(event('dropDatabase', { dropDatabase: 1 }), names)).toBe(false);
  });
  it('sanitizes provider details and rejects arbitrary run prefixes', () => {
    const error = new Error('mongodb://fictional:synthetic-secret@example.invalid/');
    error.name = 'MongoServerSelectionError';
    const safe = sanitizedAtlasError(error);
    expect(safe.message).toContain('network_or_timeout');
    expect(safe.message).not.toMatch(/mongodb:\/\/|synthetic-secret|example.invalid/);
    expect(() => authTestNames('users')).toThrow();
  });
  it('identifies nested TLS causes without exposing provider messages or endpoints', () => {
    const error = new Error('Server selection timeout with synthetic-private-detail');
    error.reason = { servers: new Map([['synthetic-private-host', { error: {
      name: 'MongoNetworkError', message: 'TLS failed at synthetic-private-host',
      cause: { code: 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR' },
    } }]]) };
    const safe = sanitizedAtlasError(error);
    expect(safe.message).toContain('tls');
    expect(safe.message).toContain('ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR');
    expect(safe.message).not.toContain('synthetic-private');
  });
});
