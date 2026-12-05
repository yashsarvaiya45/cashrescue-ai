import { afterEach, describe, expect, it } from 'vitest';
import { accountFixture, ACCOUNT_ORIGIN, ACCOUNT_PASSWORD } from './helpers/account-fixture.js';
import { createSessionController } from '../../client/src/auth/session-controller.js';

const fixtures = [];
afterEach(async () => { await Promise.all(fixtures.splice(0).map((fixture) => fixture.close())); });
async function setup() { const fixture = await accountFixture(); fixtures.push(fixture); return fixture; }

describe('frontend transport with actual Express auth and synthetic storage', () => {
  it('publishes only a mode capability with no identity, storage, or secrets', async () => {
    const fixture = await setup();
    for (const mode of ['account', 'demo', 'public-demo']) {
      const url = await fixture.start(mode);
      const response = await fetch(url + '/api/v1/capabilities');
      expect(await response.json()).toEqual({ accountMode: mode === 'account', publicDemo: mode === 'public-demo' });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('Set-Cookie')).toBeNull();
    }
    expect(fixture.serviceFactory).not.toHaveBeenCalled();
  });
  it('attests only the verified principal and rejects stale browser identity before ledger composition', async () => {
    const fixture = await setup(), browser = await fixture.browser().signIn('fictional-browser-a');
    expect((await browser.call('analysis')).headers.get('X-Workspace-User')).toBe(browser.id);
    fixture.serviceFactory.mockClear();
    const denied = await browser.call('expenses', { method: 'POST', headers: { 'X-Workspace-User': 'foreign-id' }, body: {} });
    expect(denied.status).toBe(403); expect(denied.data.error.code).toBe('WORKSPACE_CHANGED');
    expect(fixture.serviceFactory).not.toHaveBeenCalled();
    expect((await browser.call('expenses')).data.expenses).toEqual([]);
    expect((await fixture.browser().call('analysis', { headers: { 'X-Workspace-User': browser.id } })).status).toBe(401);
  });
  it('registers/logs in, saves a revisioned private invoice, and logs out through the real HTTP contract', async () => {
    const fixture = await setup(), base = await fixture.start(); let cookie = '';
    const controller = createSessionController({ fetcher: async (path, options) => {
      const headers = new Headers(options.headers); headers.set('Origin', ACCOUNT_ORIGIN);
      if (cookie) headers.set('Cookie', cookie);
      const response = await fetch(base + path, { ...options, headers });
      const cookies = response.headers.getSetCookie(); if (cookies.length) cookie = cookies.at(-1).split(';')[0];
      return response;
    } });
    await controller.bootstrap(); expect(controller.getSnapshot().phase).toBe('anonymous');
    const credentials = { email: 'fictional-client@example.test', password: ACCOUNT_PASSWORD };
    await controller.register(credentials); expect(controller.getSnapshot().phase).toBe('anonymous');
    await controller.login(credentials); const api = controller.getSnapshot().api;
    const initial = await api.loadWorkspace(new AbortController().signal);
    expect(initial.analysis.mode).toBe('account'); expect(initial.analysis.invoices).toEqual([]);
    await api.sendApi('invoices', 'POST', initial.analysis.revision, { invoiceNumber: 'FICTIONAL-R4E-1', customerName: 'Fictional Finch',
      issueDate: '2026-11-01', dueDate: '2026-11-30', amountPaise: 120_000, receivedPaise: 25_000, status: 'open' });
    const analysis = await api.requestApi('analysis'); expect(analysis.invoices[0].outstandingBalancePaise).toBe(95_000);
    await expect(api.sendApi('expenses', 'POST', initial.analysis.revision, { label: 'Fictional rent', category: 'rent', dueDate: '2026-11-30', amountPaise: 1000, status: 'scheduled' })).rejects.toMatchObject({ status: 409, code: 'STALE_LEDGER' });
    await controller.logout(); expect(controller.getSnapshot().phase).toBe('anonymous');
    expect((await fetch(base + '/api/v1/analysis', { headers: { Cookie: cookie } })).status).toBe(401);
  });
});
