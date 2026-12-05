import { revisionSchema } from '../domain/ledger-input.js';
import { LedgerError, staleLedger, unavailableLedger } from './errors.js';
import { createLedgerService } from './service.js';

// Translate only persistence failures here. Request validation and financial
// errors continue through the existing router/service error paths.
export function createAccountLedgerService(repository) {
  async function query(operation) {
    try { return await operation(); }
    catch (error) {
      if (['OWNED_LEDGER_NOT_FOUND', 'OWNERSHIP_DENIED'].includes(error?.code)) {
        throw new LedgerError(404, 'RESOURCE_NOT_FOUND', 'This workspace is unavailable.');
      }
      if (error instanceof LedgerError && [409, 503].includes(error.status)) throw error;
      throw unavailableLedger();
    }
  }
  const safeRepository = {
    requiresRevision: true,
    read: () => query(() => repository.read()),
    replace: (revision, snapshot) => query(() => repository.replace(revision, snapshot)),
  };
  const service = createLedgerService(safeRepository, 'account');
  return Object.freeze({
    ...service,
    async simulate(actions, revision) {
      revisionSchema.parse(revision);
      const current = await service.records('invoices');
      if (revision !== current.revision) throw staleLedger();
      const ownedIds = new Set(current.invoices.map(({ id }) => id));
      if (actions.some(({ invoiceId }) => !ownedIds.has(invoiceId))) {
        throw new LedgerError(404, 'RECORD_NOT_FOUND', 'This record no longer exists.');
      }
      // The original deterministic engine still validates eligibility/amounts
      // and rereads under the expected revision if the ledger changed meanwhile.
      return service.simulate(actions, revision);
    },
  });
}
