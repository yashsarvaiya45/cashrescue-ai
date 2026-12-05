import express from 'express';
import { z } from 'zod';
import { draftReminder, explainCrisis, languageSchema } from '../ai/drafts.js';
import { extractInvoice } from '../ai/extraction.js';
import { readInvoiceUpload } from '../ai/upload.js';
import { ledgerIdSchema, revisionSchema } from '../domain/ledger-input.js';
import { rescueActionsSchema } from '../domain/rescue.js';
import { LedgerError } from '../ledger/errors.js';

const draftInput = z.strictObject({ revision: revisionSchema, language: languageSchema });
const explainInput = draftInput.extend({ actions: rescueActionsSchema.default([]) });

// One router-wide budget covers all owners, including pending uploads. A slot
// remains held through provider settlement even after the HTTP client leaves.
function limitAi({ max = 12, windowMs = 60_000, concurrent = 2 } = {}) {
  let resetAt = 0;
  let used = 0;
  let active = 0;
  const leases = new WeakMap();
  function admit(req, res, next) {
    const now = Date.now();
    if (now >= resetAt) {
      resetAt = now + windowMs;
      used = 0;
    }
    if (active >= concurrent || used >= max) {
      res.set('Retry-After', String(active >= concurrent ? 3 : Math.max(1, Math.ceil((resetAt - now) / 1000))));
      return next(new LedgerError(429, 'AI_RATE_LIMIT', 'Too many AI requests. Try again shortly.'));
    }
    used += 1;
    active += 1;
    const controller = new AbortController();
    const lease = { started: false, signal: controller.signal, release };
    let released = false;
    function release() {
      if (released) return;
      released = true;
      active -= 1;
      leases.delete(req);
      req.off('aborted', disconnect);
      res.off('close', disconnect);
    }
    function disconnect() {
      controller.abort();
      // Before the handler starts, no provider can be running. Once started,
      // only its finally block can release; abort is a request, not proof.
      if (!lease.started) release();
    }
    leases.set(req, lease);
    req.once('aborted', disconnect);
    res.once('close', disconnect);
    return next();
  }
  function handle(operation) {
    return async (req, res) => {
      const lease = leases.get(req);
      if (!lease) return; // A parser/upload was abandoned before work started.
      if (req.aborted || res.destroyed) { lease.release(); return; }
      lease.started = true;
      try {
        const result = await operation(req, lease.signal);
        if (!res.destroyed && !req.aborted) res.json(result);
      } catch (error) {
        if (!res.destroyed && !req.aborted) throw error;
      } finally {
        lease.release();
      }
    };
  }
  return { admit, handle };
}

export function createAiRouter(service, { mode, provider, rateLimit }) {
  const router = express.Router();
  const serviceFor = typeof service === 'function' ? service : () => service;
  const activeProvider = mode === 'public-demo' ? null : provider;
  const json = express.json({ limit: '8kb' });
  const limited = limitAi(rateLimit);
  // Only this request's cancellation state is captured. No owner, prompt or
  // signal is stored on the shared provider or on a module-level singleton.
  const providerFor = (signal) => activeProvider && ({
    model: activeProvider.model,
    generate(input) {
      signal.throwIfAborted();
      return activeProvider.generate({ ...input, signal });
    },
  });

  router.get('/ai/status', (_req, res) => res.json({
    configured: Boolean(activeProvider), model: activeProvider?.model ?? null,
  }));
  router.post('/invoices/extract', (_req, _res, next) => {
    if (mode === 'public-demo') return next(new LedgerError(403, 'READ_ONLY', 'Invoice upload is unavailable in the public demo.'));
    if (!activeProvider) return next(new LedgerError(503, 'AI_UNAVAILABLE', 'Gemini scanning is unavailable. Enter the invoice manually.'));
    return next();
  }, limited.admit, readInvoiceUpload, limited.handle((req, signal) => extractInvoice(providerFor(signal), req.file)));
  router.post('/ai/explanation', limited.admit, json, limited.handle((req, signal) =>
    explainCrisis(serviceFor(req), providerFor(signal), explainInput.parse(req.body))));
  router.post('/invoices/:id/reminder-draft', limited.admit, json, limited.handle((req, signal) =>
    draftReminder(serviceFor(req), providerFor(signal), ledgerIdSchema.parse(req.params.id), draftInput.parse(req.body))));
  return router;
}
