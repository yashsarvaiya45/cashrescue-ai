import { once } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAccountRuntime } from '../src/auth/runtime.js';
import { readEnv } from '../src/config/env.js';
import { databaseDouble } from './helpers/auth-storage-double.js';

let server;
afterEach(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  server = null;
});

it('uses injected storage through real auth HTTP and ignores request-supplied collection selectors', async () => {
  const db = databaseDouble(), bindings = db.isolatedBindings();
  const settings = readEnv({ ACCOUNT_MODE: 'true', MONGODB_URI: 'mongodb://127.0.0.1/cashrescue_ai',
    ACCOUNT_ORIGIN: 'http://127.0.0.1:5174', SESSION_SECRET: 'r4c2-fictional-secret-for-http-injection-tests-only-123456' });
  const runtime = await createAccountRuntime({ connection: db.connection, settings, bindings });
  server = createApp({ mode: 'account', accountRuntime: runtime }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  let cookie = 'sessions=auth_sessions; ownerLedgerModel=cashrescueledgers', csrf;
  async function request(path, method = 'GET', body) {
    const response = await fetch(base + '/api/v1/' + path + '?sessionCollection=auth_sessions&userModel=users', {
      method, signal: AbortSignal.timeout(5_000),
      headers: { Origin: settings.ACCOUNT_ORIGIN, Cookie: cookie, 'X-Session-Collection': 'auth_sessions',
        'X-Ledger-Collection': 'cashrescueledgers', ...(csrf && { 'X-CSRF-Token': csrf }),
        ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const setCookies = response.headers.getSetCookie();
    if (setCookies.length) cookie = setCookies.at(-1).split(';')[0] + '; sessions=auth_sessions';
    const data = response.status === 204 ? null : await response.json();
    if (data?.csrfToken) csrf = data.csrfToken;
    return { status: response.status, data };
  }
  expect((await request('auth/csrf')).status).toBe(200);
  const credentials = { email: 'fictional.http@example.test', password: 'Fictional R4C2 HTTP password phrase' };
  expect((await request('auth/register', 'POST', { ...credentials, bindings: { sessions: 'auth_sessions' } })).status).toBe(400);
  expect((await request('auth/register', 'POST', credentials)).status).toBe(200);
  expect((await request('auth/login', 'POST', { ...credentials, collectionName: 'users' })).status).toBe(400);
  const loggedIn = await request('auth/login', 'POST', credentials);
  expect(loggedIn.status).toBe(200);
  expect((await request('auth/me')).data.user.id).toBe(loggedIn.data.user.id);
  const userRecords = bindings.userModel.collection.collection.records;
  const ledgers = bindings.ownerLedgerModel.collection.collection.records;
  expect(userRecords.size).toBe(1); expect(ledgers.size).toBe(1);
  expect([...ledgers.values()][0].ownerId).toBe(loggedIn.data.user.id);
  expect(bindings.sessions.records.size).toBeGreaterThan(0);
  expect(bindings.rateLimits.records.size).toBeGreaterThan(0);
  expect(bindings.revocations.records.size).toBeGreaterThan(0);
  expect((await request('settings')).status).toBe(200);
  expect((await request('auth/logout', 'POST')).status).toBe(204);
  expect((await request('auth/me')).status).toBe(401);
  for (const [name, collection] of db.collections) {
    if (!name.startsWith('cashrescue_test_r4c_')) {
      expect(collection.records.size).toBe(0);
      for (const method of ['createIndex', 'insertOne', 'updateOne', 'deleteOne', 'findOneAndUpdate']) {
        expect(collection[method]).not.toHaveBeenCalled();
      }
    }
  }
});
