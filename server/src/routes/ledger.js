import express from 'express';
import {
  expenseInputSchema, expensePatchSchema, invoiceInputSchema, invoicePatchSchema,
  ledgerIdSchema, revisionSchema, settingsInputSchema,
} from '../domain/ledger-input.js';

const recordInputs = [
  ['invoices', invoiceInputSchema, invoicePatchSchema],
  ['expenses', expenseInputSchema, expensePatchSchema],
];

function readRevision(req) {
  return revisionSchema.optional().parse(req.get('X-Ledger-Revision'));
}

export function createLedgerRouter(service) {
  const router = express.Router();
  const serviceFor = typeof service === 'function' ? service : () => service;
  const json = express.json({ limit: '8kb' });

  router.get('/settings', async (req, res) => res.json(await serviceFor(req).settings()));
  router.put('/settings', json, async (req, res) => {
    res.json(await serviceFor(req).updateSettings(settingsInputSchema.parse(req.body), readRevision(req)));
  });

  for (const [type, createInput, patchInput] of recordInputs) {
    router.get('/' + type, async (req, res) => res.json(await serviceFor(req).records(type)));
    router.post('/' + type, json, async (req, res) => {
      const result = await serviceFor(req).saveRecord(type, null, createInput.parse(req.body), readRevision(req));
      res.status(201).json(result);
    });
    router.patch('/' + type + '/:id', json, async (req, res) => {
      const id = ledgerIdSchema.parse(req.params.id);
      res.json(await serviceFor(req).saveRecord(type, id, patchInput.parse(req.body), readRevision(req)));
    });
    router.delete('/' + type + '/:id', async (req, res) => {
      const id = ledgerIdSchema.parse(req.params.id);
      res.json(await serviceFor(req).deleteRecord(type, id, readRevision(req)));
    });
  }

  router.post('/demo/reset', async (req, res) => res.json(await serviceFor(req).reset(readRevision(req))));
  return router;
}
