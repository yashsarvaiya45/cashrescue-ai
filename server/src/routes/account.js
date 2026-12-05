import express from 'express';
import { LedgerError } from '../ledger/errors.js';
import { createAnalysisRouter } from './analysis.js';
import { createAiRouter } from './ai.js';
import { createLedgerRouter } from './ledger.js';

export function createAccountFinancialRouter(runtime, { aiProvider, aiRateLimit } = {}) {
  const router = express.Router();
  router.use(runtime.protect);
  // Optional browser precondition prevents an old tab from applying a draft
  // after the shared session cookie switches users. It can only deny access;
  // it never selects a ledger or overrides the authenticated principal.
  router.use((req, _res, next) => {
    const expectedUser = req.get('X-Workspace-User');
    if (expectedUser && expectedUser !== req.user.id) return next(new LedgerError(403, 'WORKSPACE_CHANGED', 'Your session changed. Reload the workspace before continuing.'));
    next();
  });
  router.use((req, _res, next) => {
    try {
      // req.user was established by the session boundary, never from HTTP IDs.
      req.ledgerService = runtime.createLedgerServiceForUser(req.user.id);
      next();
    } catch (error) { next(error); }
  });
  // Read-only identity attestation for the browser's request scope. This header
  // never selects an owner or grants access; req.user remains authoritative.
  router.use((req, res, next) => { res.set('X-Workspace-User', req.user.id); next(); });
  router.post('/demo/reset', () => { throw new LedgerError(403, 'RESET_DISABLED', 'Reset is available in local demo mode only.'); });
  router.use('/sandbox', () => { throw new LedgerError(403, 'SANDBOX_DISABLED', 'Use the separate public demo for synthetic sandbox operations.'); });
  const serviceFor = (req) => req.ledgerService;
  router.use('/analysis', createAnalysisRouter(serviceFor));
  router.use(createAiRouter(serviceFor, { mode: 'account', provider: aiProvider, rateLimit: aiRateLimit }));
  router.use(createLedgerRouter(serviceFor));
  return router;
}
