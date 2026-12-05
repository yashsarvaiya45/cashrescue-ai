import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { LedgerError } from '../src/ledger/errors.js';
import { accountFixture, ACCOUNT_ORIGIN } from './helpers/account-fixture.js';

const resources = [], pending = [], controllers = [];
const extraction = { invoiceNumber: 'FICTIONAL-R71', customerName: 'Fictional R71 Customer', amount: '1000.25',
  currency: 'INR', issueDate: '2026-11-13', dueDate: '2026-11-25' };
function controlledProvider() {
  return { model: 'gemini-fictional-lifecycle-test', generate: vi.fn(input => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const result = input.jsonSchema.properties.focus ? { focus: 'expenses', nextStep: 'confirm' }
      : input.jsonSchema.properties.tone ? { tone: 'courteous', request: 'paymentUpdate' } : extraction;
    pending.push({ input, resolve: () => resolve(JSON.stringify(result)), reject });
    return promise;
  }) };
}
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  for (const operation of pending.splice(0)) operation.resolve();
  for (const close of resources.splice(0)) await close();
  vi.restoreAllMocks();
});
async function setup(aiRateLimit = { max: 100, concurrent: 1 }) {
  const provider = controlledProvider();
  const server = createApp({ aiProvider: provider, aiRateLimit }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  resources.push(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/';
  const revision = (await fetch(base + 'analysis').then(r => r.json())).revision;
  return { base, revision, provider, server };
}
function post(base, path, body, signal) {
  return fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
}
function scan(base, signal) {
  const body = new FormData();
  body.append('invoice', new Blob(['%PDF-1.7\nFictional lifecycle invoice'], { type: 'application/pdf' }), 'fictional.pdf');
  return fetch(base + 'invoices/extract', { method: 'POST', body, signal });
}
function abortController() { const controller = new AbortController(); controllers.push(controller); return controller; }
async function called(provider, count) { await vi.waitFor(() => expect(provider.generate).toHaveBeenCalledTimes(count)); }
async function cancelled(operation) { await vi.waitFor(() => expect(operation.input.signal?.aborted).toBe(true)); }
async function limited(response) {
  expect(response.status).toBe(429); expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  expect((await response.json()).error.code).toBe('AI_RATE_LIMIT');
}

describe('AI slots follow provider settlement, using controlled fictional operations', () => {
  it('holds a successful operation and makes its slot available after settlement', async () => {
    const { base, provider } = await setup();
    const first = scan(base); await called(provider, 1);
    await limited(await scan(base)); pending[0].resolve(); expect((await first).status).toBe(200);
    const second = scan(base); await called(provider, 2); pending[1].resolve(); expect((await second).status).toBe(200);
  });

  it.each([[502, 'AI_PROVIDER'], [504, 'AI_TIMEOUT']])('releases after provider failure %i without changing the code', async (status, code) => {
    const { base, provider } = await setup();
    const first = scan(base); await called(provider, 1);
    pending[0].reject(new LedgerError(status, code, 'Fictional safe provider failure.'));
    const response = await first; expect(response.status).toBe(status); expect((await response.json()).error.code).toBe(code);
    const second = scan(base); await called(provider, 2); pending[1].resolve(); expect((await second).status).toBe(200);
  });

  it('retains capacity across a disconnect and rate-window rollover when cancellation is ignored', async () => {
    const now = Date.now(); let clock = now; vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const { base, revision, provider } = await setup({ max: 12, concurrent: 1, windowMs: 60_000 });
    const controller = abortController();
    const first = post(base, 'ai/explanation', { revision, language: 'en' }, controller.signal).catch(() => null);
    await called(provider, 1); controller.abort(); await first; await cancelled(pending[0]);
    clock += 60_001;
    for (let i = 0; i < 5; i++) await limited(await scan(base));
    expect(provider.generate).toHaveBeenCalledOnce();
    pending[0].resolve();
    // Let the handler's promise continuations settle before the next admission.
    await new Promise(resolve => setImmediate(resolve));
    const second = scan(base); await called(provider, 2);
    pending[1].resolve(); expect((await second).status).toBe(200);
  });

  it('waits for cancellation rejection rather than releasing when the abort signal arrives', async () => {
    const { base, provider } = await setup(); const controller = abortController();
    const first = scan(base, controller.signal).catch(() => null); await called(provider, 1);
    controller.abort(); await first; await cancelled(pending[0]);
    await limited(await scan(base)); expect(provider.generate).toHaveBeenCalledOnce();
    pending[0].reject(new LedgerError(504, 'AI_TIMEOUT', 'Fictional confirmed cancellation.'));
    await new Promise(resolve => setImmediate(resolve));
    const second = scan(base); await called(provider, 2); pending[1].resolve(); expect((await second).status).toBe(200);
  });

  it.each(['abort-first', 'completion-first'])('handles %s without double release or cancelling the next request', async order => {
    const { base, provider } = await setup({ max: 100 }); // Default concurrent limit is two.
    const controller = abortController();
    const first = scan(base, controller.signal).catch(() => null); await called(provider, 1);
    if (order === 'abort-first') { controller.abort(); await cancelled(pending[0]); pending[0].resolve(); }
    else { pending[0].resolve(); const response = await first; expect(response.status).toBe(200); controller.abort(); }
    await first;
    const second = scan(base); await called(provider, 2);
    const third = scan(base); await called(provider, 3);
    expect(pending[1].input.signal.aborted).toBe(false); expect(pending[2].input.signal.aborted).toBe(false);
    await limited(await scan(base)); expect(provider.generate).toHaveBeenCalledTimes(3);
    pending[1].resolve(); pending[2].resolve(); expect((await second).status).toBe(200); expect((await third).status).toBe(200);
  });

  it.each(['abort-first', 'completion-first'])('keeps exactly two slots after a same-turn %s race', async order => {
    const { base, provider } = await setup({ max: 100 });
    const controller = abortController();
    const first = scan(base, controller.signal).catch(() => null); await called(provider, 1);
    if (order === 'abort-first') { controller.abort(); pending[0].resolve(); }
    else { pending[0].resolve(); controller.abort(); }
    await first; await new Promise(resolve => setImmediate(resolve));
    const second = scan(base); await called(provider, 2);
    const third = scan(base); await called(provider, 3);
    await limited(await scan(base)); expect(provider.generate).toHaveBeenCalledTimes(3);
    pending[1].resolve(); pending[2].resolve(); expect((await second).status).toBe(200); expect((await third).status).toBe(200);
  });

  it('releases an abandoned partial upload before a provider can start', async () => {
    const { base, provider, server } = await setup();
    const incoming = once(server, 'request');
    const upload = httpRequest(base + 'invoices/extract', { method: 'POST', headers: {
      'Content-Type': 'multipart/form-data; boundary=fictional-r71',
    } });
    upload.on('error', () => {});
    upload.write('--fictional-r71\r\nContent-Disposition: form-data; name="invoice"; filename="fictional.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\nFictional partial upload');
    const [request] = await incoming;
    const aborted = once(request, 'aborted'); upload.destroy(); await aborted;
    expect(provider.generate).not.toHaveBeenCalled();
    const next = scan(base); await called(provider, 1); pending[0].resolve(); expect((await next).status).toBe(200);
  });

  it('releases validation and upload failures before any provider starts', async () => {
    const { base, provider } = await setup();
    expect((await post(base, 'ai/explanation', { language: 'fr' })).status).toBe(400);
    expect((await fetch(base + 'invoices/extract', { method: 'POST', body: new FormData() })).status).toBe(400);
    expect(provider.generate).not.toHaveBeenCalled();
    const next = scan(base); await called(provider, 1); pending[0].resolve(); expect((await next).status).toBe(200);
  });

  it('shares only capacity between owners, retains their own invoice facts and cancels only the disconnected request', async () => {
    const provider = controlledProvider();
    const fixture = await accountFixture({ provider, aiRateLimit: { max: 100, concurrent: 1 } }); resources.push(() => fixture.close());
    const a = await fixture.browser().signIn('fictional-r71-a'), b = await fixture.browser().signIn('fictional-r71-b');
    const ids = [];
    for (const [owner, name] of [[a, 'Fictional R71 A'], [b, 'Fictional R71 B']]) {
      const invoice = await owner.call('invoices', { method: 'POST', revision: await owner.revision(), body: {
        invoiceNumber: 'FICTIONAL-R71', customerName: name, amountPaise: 100_025, receivedPaise: 25,
        issueDate: '2026-11-01', dueDate: '2026-11-25', status: 'open',
      } }); expect(invoice.status).toBe(201); ids.push(invoice.data.record.id);
    }
    const controller = abortController();
    // Use the actual session and CSRF-protected HTTP boundary, not an owner parameter.
    const url = await fixture.start();
    const first = fetch(url + '/api/v1/invoices/' + ids[0] + '/reminder-draft', { method: 'POST', signal: controller.signal,
      headers: { Origin: ACCOUNT_ORIGIN, Cookie: a.cookie, 'X-CSRF-Token': a.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: await a.revision(), language: 'en' }) }).catch(() => null);
    await called(provider, 1); controller.abort(); await first; await cancelled(pending[0]);
    // Both owners use this router instance, whose limit is independent of other app instances.
    const options = { url, method: 'POST', body: { revision: await b.revision(), language: 'en' } };
    expect((await b.call('invoices/' + ids[1] + '/reminder-draft', options)).status).toBe(429);
    pending[0].resolve(); await new Promise(resolve => setImmediate(resolve));
    const second = b.call('invoices/' + ids[1] + '/reminder-draft', options); await called(provider, 2);
    expect(pending[1].input.signal.aborted).toBe(false); pending[1].resolve();
    const result = await second; expect(result.status).toBe(200); expect(result.data.body).toContain('Fictional R71 B');
    expect(result.data.body).not.toContain('Fictional R71 A'); expect(result.data.body).toContain('₹1,000');
  });
});
