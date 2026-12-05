import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ledgerIdSchema, ledgerSchema, normalizeInvoiceNumber, revisionSchema } from '../domain/ledger-input.js';
import { staleLedger, unavailableLedger } from './errors.js';

const ownerIdSchema = z.string().min(1).max(256).refine((value) => value === value.trim());
const ownerContextSchema = z.strictObject({ ownerId: ownerIdSchema });

// Internal diagnostics only. Future HTTP handlers must conceal whether a
// requested foreign business exists, rather than returning these distinctions.
export class OwnerRepositoryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OwnerRepositoryError';
    this.code = code;
  }
}

const missing = () => new OwnerRepositoryError('OWNED_LEDGER_NOT_FOUND', 'No ledger exists for this owner.');
const denied = () => new OwnerRepositoryError('OWNERSHIP_DENIED', 'The requested business is outside this owner context.');

const ownerSnapshotSchema = ledgerSchema.superRefine(({ business, invoices, expenses }, context) => {
  const invoiceNumbers = new Set();
  for (const [kind, records] of [['invoices', invoices], ['expenses', expenses]]) {
    const ids = new Set();
    for (const [index, record] of records.entries()) {
      if (record.businessId !== business.id) {
        context.addIssue({ code: 'custom', path: [kind, index, 'businessId'], message: 'Use this ledger business ID.' });
      }
      if (ids.has(record.id)) {
        context.addIssue({ code: 'custom', path: [kind, index, 'id'], message: 'Record IDs must be unique.' });
      }
      ids.add(record.id);
      if (kind === 'invoices') {
        const number = normalizeInvoiceNumber(record.invoiceNumber);
        if (invoiceNumbers.has(number)) {
          context.addIssue({ code: 'custom', path: [kind, index, 'invoiceNumber'], message: 'Use a unique invoice number.' });
        }
        invoiceNumbers.add(number);
      }
    }
  }
});

// A separate internal model of the SAME collection. No legacy document or
// singleton model changes; indexing happens only when this repository is used.
const ownerDocumentSchema = new mongoose.Schema({
  _id: { type: String, immutable: true },
  ownerId: {
    type: String, required: true, immutable: true,
    validate: (value) => ownerIdSchema.safeParse(value).success,
  },
  snapshot: {
    type: mongoose.Schema.Types.Mixed, required: true,
    validate: (value) => ownerSnapshotSchema.safeParse(value).success,
  },
}, { bufferCommands: false, versionKey: false, strict: 'throw', autoIndex: false, autoCreate: false });

ownerDocumentSchema.index({ ownerId: 1 }, {
  name: 'unique_ledger_owner', unique: true,
  partialFilterExpression: { ownerId: { $type: 'string' } },
});

export function getOwnerLedgerModel(connection = mongoose.connection) {
  return connection.models.CashRescueOwnerLedger
    ?? connection.model('CashRescueOwnerLedger', ownerDocumentSchema, 'cashrescueledgers');
}

function emptySnapshot() {
  return ownerSnapshotSchema.parse({
    revision: randomUUID(),
    business: {
      id: randomUUID(), name: 'My business', currency: 'INR', openingBalancePaise: 0,
      forecastStartDate: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(),
    },
    invoices: [], expenses: [],
  });
}

/**
 * Server-internal only: ownerContext must eventually come from verified auth,
 * NEVER from HTTP input. Shape validation is not identity verification. This
 * factory is deliberately not imported by app.js, routes, or startup.
 * initialize() explicitly creates an empty workspace; read() never seeds one.
 */
export function createOwnerScopedMongoRepository({ ownerContext, connection = mongoose.connection, model } = {}) {
  const identity = ownerContextSchema.safeParse(ownerContext);
  if (!identity.success) {
    throw new OwnerRepositoryError('INVALID_OWNER_CONTEXT', 'A trusted, nonempty owner context is required.');
  }
  const { ownerId } = identity.data; // Capture a value; later caller mutations cannot switch owners.
  const ledgerModel = model ?? getOwnerLedgerModel(connection);
  let indexes;

  async function query(operation) {
    if (connection.readyState !== 1) throw unavailableLedger();
    try {
      // createIndexes is additive; never use syncIndexes/dropIndexes here.
      indexes ??= ledgerModel.createIndexes().catch((error) => { indexes = undefined; throw error; });
      await indexes;
      return await operation();
    } catch (error) {
      if (connection.readyState !== 1 || /(?:Network|Timeout|ServerSelection|NotConnected|PoolCleared)/.test(error.name)) {
        throw unavailableLedger();
      }
      throw error;
    }
  }

  function snapshotOf(record) {
    if (record.ownerId !== ownerId) throw denied();
    const snapshot = ownerSnapshotSchema.parse(record.snapshot);
    if (record._id !== snapshot.business.id) throw denied();
    return snapshot;
  }

  return Object.freeze({
    requiresRevision: true,
    async initialize() {
      return query(async () => {
        const snapshot = emptySnapshot();
        let record;
        try {
          record = await ledgerModel.findOneAndUpdate({ ownerId }, {
            $setOnInsert: { _id: snapshot.business.id, ownerId, snapshot },
          }, { upsert: true, returnDocument: 'after', runValidators: true }).lean();
        } catch (error) {
          if (error.code !== 11000) throw error;
          // Concurrent initialization may lose the unique-owner insert race.
          record = await ledgerModel.findOne({ ownerId }).lean();
          if (!record) throw error;
        }
        return snapshotOf(record);
      });
    },
    async read(businessId) {
      if (businessId !== undefined) ledgerIdSchema.parse(businessId);
      const record = await query(() => ledgerModel.findOne({
        ownerId, ...(businessId !== undefined && { _id: businessId }),
      }).lean());
      // Treat BOTH foreign and nonexistent explicit IDs as out of scope.
      // No unscoped existence lookup is made, even for internal diagnostics.
      if (!record) throw businessId === undefined ? missing() : denied();
      return snapshotOf(record);
    },
    async replace(expectedRevision, next) {
      if (expectedRevision === undefined || expectedRevision === null || expectedRevision === '') {
        throw new OwnerRepositoryError('REVISION_REQUIRED', 'Provide the ledger revision being replaced.');
      }
      revisionSchema.parse(expectedRevision);
      const snapshot = ownerSnapshotSchema.parse(next); // Rejects forged owner fields and raw update operators.
      if (snapshot.revision === expectedRevision) {
        throw new OwnerRepositoryError('REVISION_NOT_ADVANCED', 'A replacement must have a new revision.');
      }
      return query(async () => {
        const current = await ledgerModel.findOne({ ownerId }).lean();
        if (!current) throw missing();
        const previous = snapshotOf(current);
        if (snapshot.business.id !== previous.business.id) throw denied();
        if (previous.revision !== expectedRevision) throw staleLedger();
        const result = await ledgerModel.updateOne({
          _id: current._id, ownerId, 'snapshot.revision': expectedRevision,
        }, { $set: { snapshot } }, { runValidators: true });
        if (result.matchedCount !== 1) {
          const remaining = await ledgerModel.findOne({ _id: current._id, ownerId }).lean();
          if (!remaining) throw missing();
          throw staleLedger();
        }
        return true;
      });
    },
  });
}
