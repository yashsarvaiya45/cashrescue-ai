import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createDemoLedger, createMongoRepository } from '../src/ledger/repository.js';
import { createOwnerScopedMongoRepository, getOwnerLedgerModel } from '../src/ledger/owner-repository.js';
import { createLedgerService } from '../src/ledger/service.js';

// These identities are TEST DATA, never credentials or HTTP input.
const ownerA = { ownerId: 'synthetic-owner-a' };
const ownerB = { ownerId: 'synthetic-owner-b' };

function fakeMongo() {
  const documents = new Map();
  const matches = (record, filter) => Object.entries(filter).every(([field, value]) =>
    (field === 'snapshot.revision' ? record.snapshot.revision : record[field]) === value);
  const find = (filter) => [...documents.values()].find((record) => matches(record, filter));
  const copy = (value) => value ? structuredClone(value) : null;
  const model = {
    createIndexes: vi.fn().mockResolvedValue([]),
    findOne: vi.fn((filter) => {
      const result = copy(find(filter));
      return { lean: async () => result };
    }),
    findOneAndUpdate: vi.fn((filter, update) => ({
      lean: async () => {
        const existing = find(filter);
        if (existing) return copy(existing);
        const next = copy(update.$setOnInsert);
        if ([...documents.values()].some(({ ownerId }) => ownerId === next.ownerId)) {
          throw Object.assign(new Error('Duplicate owner'), { code: 11000 });
        }
        documents.set(next._id, next);
        return copy(next);
      },
    })),
    updateOne: vi.fn(async (filter, update) => {
      // Matching and replacement happen together, modeling a single Mongo write.
      const existing = find(filter);
      if (!existing) return { matchedCount: 0 };
      documents.set(existing._id, { ...existing, ...copy(update.$set) });
      return { matchedCount: 1 };
    }),
  };
  const connection = { readyState: 1 };
  const repository = (ownerContext) => createOwnerScopedMongoRepository({ ownerContext, connection, model });
  return { documents, model, connection, repository };
}

const replacement = (ledger, name = 'Fictional business') => ({
  ...structuredClone(ledger), revision: randomUUID(), business: { ...ledger.business, name },
});

describe('internal owner-scoped Mongo repository', () => {
  it.each([undefined, null, {}, { ownerId: '' }, { ownerId: '   ' }, { ownerId: ' padded ' },
    { ownerId: 12 }, { ownerId: { $ne: null } }, { ownerId: 'x'.repeat(257) },
    { ownerId: ownerA.ownerId, verified: true }, { userId: ownerA.ownerId }, ownerA.ownerId])(
    'rejects missing or invalid owner context %# before creating a model', (ownerContext) => {
      const model = vi.fn();
      expect(() => createOwnerScopedMongoRepository({ ownerContext, connection: { model, models: {} } }))
        .toThrow(expect.objectContaining({ code: 'INVALID_OWNER_CONTEXT' }));
      expect(model).not.toHaveBeenCalled();
    },
  );

  it('keeps both users independent and initializes only one ledger per owner', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const b = db.repository(ownerB);
    const [initialA, initialB] = await Promise.all([a.initialize(), b.initialize()]);
    expect(initialA.business.id).not.toBe(initialB.business.id);
    expect(initialA.invoices).toEqual([]);
    expect(initialA.expenses).toEqual([]);
    expect(initialA.business).toMatchObject({ currency: 'INR', openingBalancePaise: 0 });
    await a.replace(initialA.revision, replacement(initialA, 'Synthetic A'));
    expect((await a.initialize()).business.name).toBe('Synthetic A');
    expect(await b.read()).toEqual(initialB);
    expect(db.documents.size).toBe(2);
    expect(db.model.createIndexes).toHaveBeenCalledTimes(2);
    for (const [filter] of [...db.model.findOne.mock.calls, ...db.model.findOneAndUpdate.mock.calls, ...db.model.updateOne.mock.calls]) {
      expect([ownerA.ownerId, ownerB.ownerId]).toContain(filter.ownerId);
    }
  });

  it('does not seed on reads and distinguishes missing owned ledgers internally', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    await expect(a.read()).rejects.toMatchObject({ code: 'OWNED_LEDGER_NOT_FOUND' });
    await expect(a.replace(randomUUID(), replacement(createDemoLedger())))
      .rejects.toMatchObject({ code: 'OWNED_LEDGER_NOT_FOUND' });
    expect(db.documents.size).toBe(0);
    expect(db.model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('denies foreign reads and writes in both directions without unscoped existence checks', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const b = db.repository(ownerB);
    const [initialA, initialB] = await Promise.all([a.initialize(), b.initialize()]);
    for (const [attacker, own, foreign] of [[a, initialA, initialB], [b, initialB, initialA]]) {
      await expect(attacker.read(foreign.business.id)).rejects.toMatchObject({ code: 'OWNERSHIP_DENIED' });
      await expect(attacker.read(randomUUID())).rejects.toMatchObject({ code: 'OWNERSHIP_DENIED' });
      await expect(attacker.replace(own.revision, replacement(foreign)))
        .rejects.toMatchObject({ code: 'OWNERSHIP_DENIED' });
    }
    expect(await a.read()).toEqual(initialA);
    expect(await b.read()).toEqual(initialB);
    expect(db.model.updateOne).not.toHaveBeenCalled();
    for (const [filter] of db.model.findOne.mock.calls) expect(filter.ownerId).toBeTruthy();
  });

  it('captures immutable owner context and never includes owner metadata in updates', async () => {
    const db = fakeMongo();
    const context = { ...ownerA };
    const a = db.repository(context);
    const initial = await a.initialize();
    context.ownerId = ownerB.ownerId;
    const next = replacement(initial);
    await a.replace(initial.revision, next);
    expect(await a.read()).toEqual(next);
    expect(Object.isFrozen(a)).toBe(true);
    expect([...db.documents.values()][0].ownerId).toBe(ownerA.ownerId);
    expect(db.model.updateOne).toHaveBeenCalledWith({
      _id: initial.business.id, ownerId: ownerA.ownerId, 'snapshot.revision': initial.revision,
    }, { $set: { snapshot: next } }, { runValidators: true });
  });

  it.each(['ownerId', 'ownerContext', '$set'])('rejects forged %s in replacement data', async (field) => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    const next = replacement(initial);
    next[field] = field === 'ownerId' ? ownerB.ownerId : { ownerId: ownerB.ownerId };
    await expect(a.replace(initial.revision, next)).rejects.toMatchObject({ name: 'ZodError' });
    expect(await a.read()).toEqual(initial);
    expect(db.model.updateOne).not.toHaveBeenCalled();
  });

  it('rejects nested ownership forgery and records moved from another business', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    const next = replacement(initial);
    next.business.ownerId = ownerB.ownerId;
    await expect(a.replace(initial.revision, next)).rejects.toMatchObject({ name: 'ZodError' });
    delete next.business.ownerId;
    next.invoices = createDemoLedger().invoices;
    await expect(a.replace(initial.revision, next)).rejects.toMatchObject({ name: 'ZodError' });
    expect(db.model.updateOne).not.toHaveBeenCalled();
  });

  it.each([undefined, null, ''])('requires an expected revision (%s)', async (revision) => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    await expect(a.replace(revision, replacement(initial))).rejects.toMatchObject({ code: 'REVISION_REQUIRED' });
    expect(db.model.updateOne).not.toHaveBeenCalled();
  });

  it('rejects malformed or unchanged revisions and stale updates', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    await expect(a.replace('bad-revision', replacement(initial))).rejects.toMatchObject({ name: 'ZodError' });
    await expect(a.replace(initial.revision, initial)).rejects.toMatchObject({ code: 'REVISION_NOT_ADVANCED' });
    const next = replacement(initial);
    await a.replace(initial.revision, next);
    await expect(a.replace(initial.revision, replacement(initial))).rejects.toMatchObject({ code: 'STALE_LEDGER' });
    expect(await a.read()).toEqual(next);
  });

  it('allows only one of two concurrent writes using the same revision', async () => {
    const db = fakeMongo();
    const a1 = db.repository(ownerA);
    const a2 = db.repository(ownerA);
    const initial = await a1.initialize();
    await a2.read();
    let arrivals = 0;
    let releaseReads;
    const bothRead = new Promise((resolve) => { releaseReads = resolve; });
    const readTogether = (filter) => {
      expect(filter).toEqual({ ownerId: ownerA.ownerId });
      const captured = structuredClone(db.documents.get(initial.business.id));
      return { lean: async () => {
        if (++arrivals === 2) releaseReads();
        await bothRead;
        return captured;
      } };
    };
    // Force BOTH preflight reads to see the old revision. The atomic update,
    // not just an earlier revision check, must decide the winner.
    db.model.findOne.mockImplementationOnce(readTogether).mockImplementationOnce(readTogether);
    const attempts = [replacement(initial, 'First'), replacement(initial, 'Second')];
    const results = await Promise.allSettled([
      a1.replace(initial.revision, attempts[0]), a2.replace(initial.revision, attempts[1]),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.find(({ status }) => status === 'rejected').reason.code).toBe('STALE_LEDGER');
    expect(await a1.read()).toEqual(attempts[results.findIndex(({ status }) => status === 'fulfilled')]);
    expect(db.model.updateOne).toHaveBeenCalledTimes(2);
  });

  it('recovers a unique-owner initialization race without reseeding', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    db.model.findOneAndUpdate.mockImplementationOnce(() => ({
      lean: async () => { throw Object.assign(new Error('Duplicate owner'), { code: 11000 }); },
    }));
    expect(await db.repository(ownerA).initialize()).toEqual(initial);
    expect(db.documents.size).toBe(1);
  });

  it('does not conceal unrelated duplicate-key errors', async () => {
    const db = fakeMongo();
    const error = Object.assign(new Error('Other duplicate'), { code: 11000 });
    db.model.findOneAndUpdate.mockImplementationOnce(() => ({ lean: async () => { throw error; } }));
    await expect(db.repository(ownerA).initialize()).rejects.toBe(error);
  });

  it('fails closed on unavailable database or failed indexes and retries index preparation', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    db.connection.readyState = 0;
    await expect(a.initialize()).rejects.toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
    expect(db.model.createIndexes).not.toHaveBeenCalled();
    db.connection.readyState = 1;
    db.model.createIndexes.mockRejectedValueOnce(new Error('Index unavailable'));
    await expect(a.initialize()).rejects.toThrow('Index unavailable');
    expect(db.model.findOneAndUpdate).not.toHaveBeenCalled();
    await a.initialize();
    expect(db.model.createIndexes).toHaveBeenCalledTimes(2);
    db.model.findOne.mockImplementationOnce(() => ({ lean: async () => {
      throw Object.assign(new Error('Private detail'), { name: 'MongoNetworkError' });
    } }));
    await expect(a.read()).rejects.toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
  });

  it('reports a disappeared owned document separately from a revision conflict', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    db.model.updateOne.mockImplementationOnce(async () => {
      db.documents.delete(initial.business.id);
      return { matchedCount: 0 };
    });
    await expect(a.replace(initial.revision, replacement(initial))).rejects.toMatchObject({ code: 'OWNED_LEDGER_NOT_FOUND' });
  });
});

describe('owner model and service compatibility', () => {
  it('uses the existing collection with an immutable owner and an additive partial unique index', async () => {
    const connection = mongoose.createConnection();
    const model = getOwnerLedgerModel(connection);
    createMongoRepository({ connection }); // Compile the legacy model without connecting.
    expect(model.collection.name).toBe(connection.models.CashRescueLedger.collection.name);
    expect(model.schema.options.autoIndex).toBe(false);
    expect(model.schema.options.autoCreate).toBe(false);
    expect(model.schema.indexes()).toContainEqual([{ ownerId: 1 }, {
      name: 'unique_ledger_owner', unique: true, partialFilterExpression: { ownerId: { $type: 'string' } },
    }]);
    const snapshot = createDemoLedger();
    await expect(new model({ _id: snapshot.business.id, ownerId: ownerA.ownerId, snapshot }).validate())
      .resolves.toBeUndefined();
    const document = model.hydrate({ _id: snapshot.business.id, ownerId: ownerA.ownerId, snapshot });
    document.ownerId = ownerB.ownerId;
    expect(document.ownerId).toBe(ownerA.ownerId);
    await expect(new model({ _id: 'missing-owner', snapshot }).validate()).rejects.toThrow();
    await expect(new model({ _id: 'bad-money', ownerId: ownerA.ownerId, snapshot: {
      ...snapshot, business: { ...snapshot.business, openingBalancePaise: 0.5 },
    } }).validate()).rejects.toThrow();
  });

  it('reuses ledger business rules and requires revisions at the service boundary too', async () => {
    const db = fakeMongo();
    const a = db.repository(ownerA);
    const initial = await a.initialize();
    const service = createLedgerService(a, 'database');
    const invoice = {
      invoiceNumber: 'FICTIONAL-1', customerName: 'Synthetic customer',
      issueDate: initial.business.forecastStartDate, dueDate: initial.business.forecastStartDate,
      amountPaise: 10_001, receivedPaise: 1, status: 'open',
    };
    await expect(service.saveRecord('invoices', null, invoice)).rejects.toMatchObject({ name: 'ZodError' });
    await expect(service.simulate([])).rejects.toMatchObject({ name: 'ZodError' });
    const saved = await service.saveRecord('invoices', null, invoice, initial.revision);
    expect(saved.record.outstandingBalancePaise).toBe(10_000);
    expect(saved.record.businessId).toBe(initial.business.id);
    expect((await service.analysis()).baseline.days[0].incomingPaise).toBe(10_000);
    await expect(service.saveRecord('invoices', null, invoice, saved.revision)).rejects.toMatchObject({ code: 'DUPLICATE_INVOICE' });
    await expect(service.saveRecord('invoices', saved.record.id, { receivedPaise: 10_002 }, saved.revision))
      .rejects.toMatchObject({ name: 'ZodError' });
  });

  it('rejects foreign record IDs through services in both directions', async () => {
    const db = fakeMongo();
    const services = await Promise.all([ownerA, ownerB].map(async (owner) => {
      const repository = db.repository(owner);
      await repository.initialize();
      return createLedgerService(repository, 'database');
    }));
    const created = await Promise.all(services.map(async (service) => {
      const { business, revision } = await service.settings();
      return service.saveRecord('expenses', null, {
        label: 'Synthetic rent', category: 'rent', dueDate: business.forecastStartDate,
        amountPaise: 100, status: 'scheduled',
      }, revision);
    }));
    for (const index of [0, 1]) {
      const service = services[index];
      const revision = created[index].revision;
      const foreignId = created[1 - index].record.id;
      await expect(service.deleteRecord('expenses', foreignId, revision)).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
      await expect(service.saveRecord('expenses', foreignId, { amountPaise: 1 }, revision))
        .rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
      expect((await service.records('expenses')).expenses).toEqual([created[index].record]);
    }
  });

  it('constructs the public app without initializing an owner repository', () => {
    const database = { read: vi.fn(), replace: vi.fn(), initialize: vi.fn() };
    createApp({ mode: 'public-demo', repository: database });
    expect(database.read).not.toHaveBeenCalled();
    expect(database.initialize).not.toHaveBeenCalled();
    expect(database.replace).not.toHaveBeenCalled();
  });
});
