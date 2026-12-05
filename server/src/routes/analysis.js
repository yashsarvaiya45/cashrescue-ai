import express from 'express';
import { z } from 'zod';
import { revisionSchema } from '../domain/ledger-input.js';
import { rescueActionsSchema } from '../domain/rescue.js';

const simulationRequest = z.strictObject({
  actions: rescueActionsSchema,
  revision: revisionSchema.optional(),
});

export function createAnalysisRouter(service) {
  const router = express.Router();
  const serviceFor = typeof service === 'function' ? service : () => service;
  router.get('/', async (req, res) => res.json(await serviceFor(req).analysis()));
  router.post('/simulate', express.json({ limit: '8kb' }), async (req, res) => {
    const { actions, revision } = simulationRequest.parse(req.body);
    res.json(await serviceFor(req).simulate(actions, revision));
  });
  return router;
}
