import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountFixture } from './helpers/account-fixture.js';
import { IDLE_MS } from '../src/auth/security.js';

const fixtures = [];
async function setup(options) { const fixture = await accountFixture(options); fixtures.push(fixture); return fixture; }
afterEach(async () => { await Promise.all(fixtures.splice(0).map((fixture) => fixture.close())); });
const invoice = { invoiceNumber: 'SHARED-FICTIONAL-001', customerName: 'Fictional Paper Finch', issueDate: '2026-11-01',
  dueDate: '2026-11-10', amountPaise: 100_000, receivedPaise: 20_000, status: 'open' };
const expense = { label: 'Fictional payroll', category: 'payroll', dueDate: '2026-11-04', amountPaise: 60_000, status: 'scheduled' };
async function create(browser, type, body) {
  const response = await browser.call(type, { method: 'POST', revision: await browser.revision(), body });
  expect(response.status).toBe(201); return response.data.record;
}
async function configure(browser, name) {
  expect((await browser.call('settings', { method: 'PUT', revision: await browser.revision(), body: {
    name, currency: 'INR', openingBalancePaise: 0, forecastStartDate: '2026-11-01',
  } })).status).toBe(200);
}
async function twoOwners(options) {
  const fixture = await setup(options);
  const a = await fixture.browser().signIn('fictional-a'), b = await fixture.browser().signIn('fictional-b');
  await configure(a, 'Fictional Business A'); await configure(b, 'Fictional Business B');
  return { ...fixture, a, b };
}
function provider() {
  return { model: 'gemini-fictional-test', generate: vi.fn(async ({ jsonSchema }) => JSON.stringify(
    jsonSchema.properties.focus ? { focus: 'expenses', nextStep: 'confirm' }
      : jsonSchema.properties.tone ? { tone: 'courteous', request: 'paymentUpdate' }
        : { invoiceNumber: 'FICTIONAL-SCAN', customerName: 'Fictional Scanned Customer', amount: '1250.25', currency: 'INR',
          issueDate: '2026-11-01', dueDate: '2026-11-15' },
  )) };
}

describe('authenticated owner-bound financial HTTP', () => {
  it('isolates settings and invoice CRUD/partial payments in both directions', async () => {
    const { a, b, bindings, db } = await twoOwners();
    for (const [owner, other, customerName] of [[a, b, 'Fictional A Customer'], [b, a, 'Fictional B Customer']]) {
      const beforeOther = (await other.call('invoices')).data;
      const created = await create(owner, 'invoices', { ...invoice, customerName });
      expect(created.businessId).toBe((await owner.call('settings')).data.business.id);
      expect(created.outstandingBalancePaise).toBe(80_000);
      const patch = await owner.call('invoices/' + created.id, { method: 'PATCH', revision: await owner.revision(), body: { receivedPaise: 50_000 } });
      expect(patch.status).toBe(200); expect(patch.data.record.outstandingBalancePaise).toBe(50_000);
      const invalid = await owner.call('invoices/' + created.id, { method: 'PATCH', revision: patch.data.revision, body: { receivedPaise: 100_001 } });
      expect(invalid.status).toBe(400);
      expect((await owner.call('invoices')).data.revision).toBe(patch.data.revision);
      expect((await other.call('invoices')).data).toEqual(beforeOther);
      expect((await owner.call('invoices/' + created.id, { method: 'PATCH', revision: await owner.revision(), body: { receivedPaise: 100_000, status: 'paid' } })).data.record.outstandingBalancePaise).toBe(0);
      expect((await owner.call('invoices/' + created.id, { method: 'DELETE', revision: await owner.revision() })).status).toBe(200);
      expect((await owner.call('invoices')).data.invoices).toEqual([]);
    }
    // Index readiness is shared, while no application/default model was used.
    expect(bindings.ownerLedgerModel.createIndexes).toHaveBeenCalledOnce();
    expect(db.ownerLedgerModel.createIndexes).not.toHaveBeenCalled();
    expect(db.ownerLedgerModel.findOne).not.toHaveBeenCalled();
  });

  it('isolates expense create, update and delete for each owner', async () => {
    const { a, b } = await twoOwners();
    for (const [owner, other] of [[a, b], [b, a]]) {
      const created = await create(owner, 'expenses', expense);
      expect((await other.call('expenses')).data.expenses).toEqual([]);
      const patch = await owner.call('expenses/' + created.id, { method: 'PATCH', revision: await owner.revision(), body: { status: 'paid' } });
      expect(patch.status).toBe(200); expect(patch.data.record.status).toBe('paid');
      expect((await owner.call('expenses/' + created.id, { method: 'DELETE', revision: patch.data.revision })).status).toBe(200);
    }
  });

  it('returns identical 404 errors for foreign and nonexistent invoice/expense IDs', async () => {
    const { a, b } = await twoOwners();
    for (const type of ['invoices', 'expenses']) {
      const first = await create(a, type, type === 'invoices' ? invoice : expense);
      const second = await create(b, type, type === 'invoices' ? invoice : expense);
      for (const [attacker, victimId] of [[a, second.id], [b, first.id]]) {
        for (const method of ['PATCH', 'DELETE']) {
          const revision = await attacker.revision();
          const options = { method, revision, ...(method === 'PATCH' && { body: { status: 'cancelled' } }) };
          const foreign = await attacker.call(`${type}/${victimId}`, options);
          const absent = await attacker.call(`${type}/${randomUUID()}`, options);
          expect(foreign.status).toBe(404); expect(foreign.data).toEqual(absent.data);
          expect(await attacker.revision()).toBe(revision);
        }
      }
    }
  });

  it('uses per-request forecast/solver caches even when two owners have the same revision', async () => {
    const { a, b, bindings, serviceFactory } = await twoOwners();
    const ia = await create(a, 'invoices', invoice);
    const ib = await create(b, 'invoices', { ...invoice, customerName: 'Fictional B Customer', amountPaise: 200_000 });
    await create(a, 'expenses', expense); await create(b, 'expenses', { ...expense, amountPaise: 25_000 });
    const revision = randomUUID();
    for (const document of bindings.ownerLedgerModel.collection.collection.records.values()) document.snapshot.revision = revision;
    serviceFactory.mockClear();
    for (const [owner, otherId, expected] of [[a, ib.id, 60_000], [b, ia.id, 25_000], [a, ib.id, 60_000]]) {
      const analysis = await owner.call('analysis');
      expect(analysis.status).toBe(200); expect(analysis.data.mode).toBe('account');
      expect(analysis.data.baseline.maximumShortfallPaise).toBe(expected);
      expect(analysis.data.invoices.some(({ id }) => id === otherId)).toBe(false);
      const ownInvoice = analysis.data.invoices[0];
      const simulated = await owner.call('analysis/simulate', { method: 'POST', body: {
        revision, actions: [{ invoiceId: ownInvoice.id, amountPaise: expected }],
      } });
      expect(simulated.status).toBe(200); expect(simulated.data.scenario.forecast.maximumShortfallPaise).toBe(0);
      const foreign = await owner.call('analysis/simulate', { method: 'POST', body: { revision, actions: [{ invoiceId: otherId, amountPaise: 1 }] } });
      const missing = await owner.call('analysis/simulate', { method: 'POST', body: { revision, actions: [{ invoiceId: randomUUID(), amountPaise: 1 }] } });
      expect(foreign.status).toBe(404); expect(foreign.data).toEqual(missing.data);
    }
    const services = serviceFactory.mock.results.map(({ value }) => value);
    expect(new Set(services).size).toBe(services.length);
  });

  it('ignores query/header/cookie owner selection and rejects forged body ownership', async () => {
    const { a, b, browser } = await twoOwners();
    const forged = await a.call(`settings?ownerId=${b.id}&businessId=foreign`, { headers: { 'X-Owner-Id': b.id, 'X-User-Id': b.id } });
    expect(forged.data.business.name).toBe('Fictional Business A');
    const extraCookies = browser(a.cookie + '; ownerId=' + b.id + '; userId=' + b.id);
    expect((await extraCookies.call('settings')).data.business.name).toBe('Fictional Business A');
    for (const field of ['ownerId', 'businessId', 'userId', 'ownerContext']) {
      const response = await a.call('invoices', { method: 'POST', revision: await a.revision(), body: { ...invoice, [field]: b.id } });
      expect(response.status).toBe(400);
    }
    expect((await a.call('invoices')).data.invoices).toEqual([]);
    expect((await b.call('invoices')).data.invoices).toEqual([]);
  });

  it('requires revisions for every ledger write and simulation, and rejects stale/concurrent writes', async () => {
    const { a } = await twoOwners();
    const created = await create(a, 'invoices', invoice), recordExpense = await create(a, 'expenses', expense);
    const writes = [['settings', 'PUT', { name: 'Fictional', currency: 'INR', openingBalancePaise: 0, forecastStartDate: '2026-11-01' }],
      ['invoices', 'POST', { ...invoice, invoiceNumber: 'SECOND-FICTIONAL' }], ['expenses', 'POST', expense],
      ['invoices/' + created.id, 'PATCH', { receivedPaise: 25_000 }], ['expenses/' + recordExpense.id, 'PATCH', { status: 'paid' }],
      ['invoices/' + created.id, 'DELETE'], ['expenses/' + recordExpense.id, 'DELETE']];
    for (const [path, method, body] of writes) {
      expect((await a.call(path, { method, body })).status).toBe(400);
      expect((await a.call(path, { method, body, revision: randomUUID() })).status).toBe(409);
    }
    expect((await a.call('analysis/simulate', { method: 'POST', body: { actions: [] } })).status).toBe(400);
    expect((await a.call('analysis/simulate', { method: 'POST', body: { actions: [], revision: randomUUID() } })).status).toBe(409);
    const revision = await a.revision();
    const updates = await Promise.all([a.call('invoices/' + created.id, { method: 'PATCH', revision, body: { receivedPaise: 30_000 } }),
      a.call('invoices/' + created.id, { method: 'PATCH', revision, body: { receivedPaise: 40_000 } })]);
    expect(updates.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it('rejects missing sessions on every private endpoint before parsers or provider calls', async () => {
    const ai = provider(), fixture = await setup({ provider: ai }), anonymous = fixture.browser();
    for (const [path, method] of [['settings', 'GET'], ['settings', 'PUT'], ['invoices', 'GET'], ['invoices', 'POST'],
      ['invoices/foreign', 'PATCH'], ['invoices/foreign', 'DELETE'], ['expenses', 'GET'], ['expenses', 'POST'],
      ['expenses/foreign', 'PATCH'], ['expenses/foreign', 'DELETE'], ['analysis', 'GET'], ['analysis/simulate', 'POST'],
      ['ai/status', 'GET'], ['ai/explanation', 'POST'], ['invoices/extract', 'POST'], ['invoices/foreign/reminder-draft', 'POST'],
      ['demo/reset', 'POST'], ['sandbox', 'GET']]) {
      const response = await anonymous.call(path, { method, rawBody: method === 'GET' ? undefined : 'invalid unparsed payload', headers: { 'Content-Type': 'application/json' } });
      expect(response.status).toBe(401); expect(response.data.error.code).toBe('AUTH_REQUIRED');
    }
    expect(ai.generate).not.toHaveBeenCalled(); expect(fixture.serviceFactory).not.toHaveBeenCalled();
  });

  it('enforces CSRF and exact origin before all mutations including uploads and AI', async () => {
    const ai = provider(), { a, b } = await twoOwners({ provider: ai });
    for (const [path, method] of [['settings', 'PUT'], ['invoices', 'POST'], ['invoices/foreign', 'PATCH'], ['invoices/foreign', 'DELETE'],
      ['expenses', 'POST'], ['analysis/simulate', 'POST'], ['invoices/extract', 'POST'], ['ai/explanation', 'POST'],
      ['invoices/foreign/reminder-draft', 'POST'], ['demo/reset', 'POST']]) {
      const response = await a.call(path, { method, csrf: false, rawBody: 'bad payload', headers: { 'Content-Type': 'multipart/form-data; boundary=missing' } });
      expect(response.status).toBe(403); expect(response.data.error.code).toBe('CSRF_INVALID');
    }
    expect((await a.call('invoices', { method: 'POST', csrfToken: b.token, body: invoice })).data.error.code).toBe('CSRF_INVALID');
    expect((await a.call('invoices', { method: 'POST', origin: 'http://127.0.0.1:9999', body: invoice })).data.error.code).toBe('AUTH_ORIGIN');
    expect(ai.generate).not.toHaveBeenCalled();
  });

  it('enforces idle expiry, disabled status and authVersion on financial endpoints', async () => {
    for (const kind of ['idle', 'disabled', 'version']) {
      const { a, bindings } = await twoOwners();
      if (kind === 'idle') {
        for (const document of bindings.sessions.records.values()) {
          const value = JSON.parse(document.session);
          if (value.auth?.userId === a.id) { value.auth.lastSeenAt = Date.now() - IDLE_MS - 1_000; document.session = JSON.stringify(value); }
        }
      } else {
        const user = bindings.userModel.collection.collection.records.get(a.id);
        if (kind === 'disabled') user.status = 'disabled'; else user.authVersion += 1;
      }
      expect((await a.call('analysis')).status).toBe(401);
    }
  });

  it('denies session/user/revocation/limiter/save and ledger outages without fallback or secret leakage', async () => {
    const { a, bindings, db } = await twoOwners();
    const failures = [[bindings.sessions, 'findOne'], [bindings.sessions, 'updateOne'], [bindings.revocations, 'findOne'],
      [bindings.rateLimits, 'findOneAndUpdate'], [bindings.userModel.collection.collection, 'findOne'],
      [bindings.ownerLedgerModel.collection.collection, 'findOne']];
    for (const [native, method] of failures) {
      const original = native[method]; native[method] = async () => { throw new Error('mongodb Synthetic private detail'); };
      try {
        const response = await a.call('analysis'); expect(response.status).toBe(503);
        expect(JSON.stringify(response.data)).not.toMatch(/Synthetic|mongodb|passwordHash/);
      } finally { native[method] = original; }
    }
    expect(db.ownerLedgerModel.findOne).not.toHaveBeenCalled();
    expect((await a.call('analysis')).status).toBe(200);
    const native = bindings.ownerLedgerModel.collection.collection, original = native.updateOne;
    const revision = await a.revision();
    native.updateOne = async () => { throw new Error('Synthetic private write failure'); };
    try { expect((await a.call('invoices', { method: 'POST', revision, body: invoice })).status).toBe(503); }
    finally { native.updateOne = original; }
    expect(await a.revision()).toBe(revision);
    expect((await a.call('invoices')).data.invoices).toEqual([]);
  });

  it('returns 404 for a missing owned ledger without provisioning or singleton fallback', async () => {
    const { a, bindings, db } = await twoOwners();
    const documents = bindings.ownerLedgerModel.collection.collection.records;
    for (const [id, record] of documents) if (record.ownerId === a.id) documents.delete(id);
    const before = bindings.ownerLedgerModel.findOneAndUpdate.mock.calls.length;
    expect((await a.call('settings')).status).toBe(404);
    expect(bindings.ownerLedgerModel.findOneAndUpdate.mock.calls.length).toBe(before);
    expect(db.ownerLedgerModel.findOne).not.toHaveBeenCalled();
  });

  it('scopes Gemini explanations and reminders to the verified owner and conceals foreign IDs', async () => {
    const ai = provider(), { a, b } = await twoOwners({ provider: ai });
    const ia = await create(a, 'invoices', invoice), ib = await create(b, 'invoices', { ...invoice, customerName: 'Fictional B Client' });
    await create(a, 'expenses', expense); await create(b, 'expenses', { ...expense, amountPaise: 25_000 });
    for (const [owner, otherInvoice, expected] of [[a, ib, 60_000], [b, ia, 25_000]]) {
      const revision = await owner.revision(), before = ai.generate.mock.calls.length;
      const draft = (id) => owner.call(`invoices/${id}/reminder-draft`, { method: 'POST', body: { revision, language: 'en' } });
      const foreign = await draft(otherInvoice.id), absent = await draft(randomUUID());
      expect(foreign.status).toBe(404); expect(foreign.data).toEqual(absent.data);
      expect(ai.generate.mock.calls.length).toBe(before);
      const explanation = await owner.call('ai/explanation', { method: 'POST', body: { revision, language: 'en' } });
      expect(explanation.status).toBe(200); expect(explanation.data.source).toBe('gemini');
      expect(JSON.parse(ai.generate.mock.calls.at(-1)[0].parts[0].text).outgoingPaise).toBe(expected);
      const ownId = owner === a ? ia.id : ib.id;
      const reminder = await draft(ownId); expect(reminder.status).toBe(200);
      expect(reminder.data.body).not.toContain(otherInvoice.customerName);
    }
  });

  it('extracts only an unsaved draft after session/CSRF checks and preserves manual confirmation', async () => {
    const ai = provider(), { a, b } = await twoOwners({ provider: ai });
    const revision = await a.revision(), form = new FormData();
    form.append('invoice', new Blob([Buffer.from('%PDF-1.7\nsynthetic invoice only')], { type: 'application/pdf' }), 'fictional.pdf');
    const scanned = await a.call('invoices/extract', { method: 'POST', form });
    expect(scanned.status).toBe(200); expect(scanned.data.draft.amountPaise).toBe(125_025);
    expect(await a.revision()).toBe(revision); expect((await b.call('invoices')).data.invoices).toEqual([]);
    const { currency, ...draft } = scanned.data.draft;
    expect((await a.call('invoices', { method: 'POST', revision, body: { ...draft, receivedPaise: 0, status: 'open' } })).status).toBe(201);
    expect((await b.call('invoices')).data.invoices).toEqual([]);
  });

  it('preserves the process-wide AI budget across fresh owner services', async () => {
    const ai = provider(), { a, b } = await twoOwners({ provider: ai, aiRateLimit: { max: 1 } });
    const ia = await create(a, 'invoices', invoice), ib = await create(b, 'invoices', invoice);
    expect((await a.call(`invoices/${ia.id}/reminder-draft`, { method: 'POST', body: { revision: await a.revision(), language: 'en' } })).status).toBe(200);
    expect((await b.call(`invoices/${ib.id}/reminder-draft`, { method: 'POST', body: { revision: await b.revision(), language: 'en' } })).status).toBe(429);
    expect(ai.generate).toHaveBeenCalledOnce();
  });

  it('preserves private template fallbacks and manual entry when Gemini is not configured', async () => {
    const { a } = await twoOwners();
    const created = await create(a, 'invoices', invoice); await create(a, 'expenses', expense);
    const revision = await a.revision();
    const reminder = await a.call(`invoices/${created.id}/reminder-draft`, { method: 'POST', body: { revision, language: 'en' } });
    expect(reminder.status).toBe(200); expect(reminder.data.source).toBe('template');
    const explanation = await a.call('ai/explanation', { method: 'POST', body: { revision, language: 'en' } });
    expect(explanation.status).toBe(200); expect(explanation.data.source).toBe('template');
    expect((await a.call('invoices/extract', { method: 'POST' })).data.error.code).toBe('AI_UNAVAILABLE');
    expect(await a.revision()).toBe(revision);
  });

  it('keeps reset/sandbox forbidden and public-demo auth/storage isolated', async () => {
    const { a, runtime, start, serviceFactory } = await twoOwners();
    expect((await a.call('demo/reset', { method: 'POST' })).status).toBe(403);
    expect((await a.call('sandbox')).status).toBe(403);
    const url = await start('public-demo'), before = serviceFactory.mock.calls.length;
    expect((await a.call('auth/me', { url, origin: null })).status).toBe(404);
    expect((await a.call('auth/register', { url, method: 'POST', origin: url, body: {} })).status).toBe(404);
    expect((await a.call('sandbox', { url, origin: null })).status).toBe(200);
    expect(serviceFactory.mock.calls.length).toBe(before); expect(runtime.ready).toBe(true);
  });
});
