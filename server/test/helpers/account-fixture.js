import { once } from 'node:events';
import { vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { createAccountRuntime } from '../../src/auth/runtime.js';
import { readEnv } from '../../src/config/env.js';
import { databaseDouble } from './auth-storage-double.js';

export const ACCOUNT_PASSWORD = 'Fictional R4D password phrase';
export const ACCOUNT_ORIGIN = 'http://127.0.0.1:5174';
export async function accountFixture({ provider, aiRateLimit = { max: 100 } } = {}) {
  const db = databaseDouble(), bindings = db.isolatedBindings(), servers = [];
  const settings = readEnv({ ACCOUNT_MODE: 'true', ACCOUNT_ORIGIN, SESSION_SECRET: 'r4d-synthetic-secret-for-account-http-tests-only-123456789',
    MONGODB_URI: 'mongodb://127.0.0.1/cashrescue_ai' });
  const runtime = await createAccountRuntime({ connection: db.connection, settings, bindings });
  const serviceFactory = vi.fn(runtime.createLedgerServiceForUser);
  const composed = { ...runtime, createLedgerServiceForUser: serviceFactory };
  async function start(mode = 'account') {
    const server = createApp({ mode, accountRuntime: composed, aiProvider: provider, aiRateLimit }).listen(0, '127.0.0.1');
    servers.push(server); await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  const base = await start();
  function browser(initialCookie = '') {
    let cookie = initialCookie, token, id;
    return {
      get cookie() { return cookie; }, get token() { return token; }, get id() { return id; },
      async call(path, { method = 'GET', body, form, csrf = true, csrfToken = token, revision,
        origin = ACCOUNT_ORIGIN, headers = {}, url = base, rawBody } = {}) {
        const response = await fetch(url + '/api/v1/' + path, { method, signal: AbortSignal.timeout(5_000),
          headers: { ...(cookie && { Cookie: cookie }), ...(origin && { Origin: origin }),
            ...(csrf && csrfToken && { 'X-CSRF-Token': csrfToken }), ...(revision && { 'X-Ledger-Revision': revision }),
            ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
          body: form ?? rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined) });
        const cookies = response.headers.getSetCookie();
        if (cookies.length) cookie = cookies.at(-1).split(';')[0];
        const data = response.status === 204 ? null : await response.json();
        if (data?.csrfToken) token = data.csrfToken;
        if (path === 'auth/login' && data?.user) id = data.user.id;
        return { status: response.status, data, headers: response.headers };
      },
      async signIn(label) {
        const email = `${label}@example.test`;
        if ((await this.call('auth/csrf')).status !== 200) throw new Error('Synthetic CSRF setup failed.');
        if ((await this.call('auth/register', { method: 'POST', body: { email, password: ACCOUNT_PASSWORD } })).status !== 200) throw new Error('Synthetic registration setup failed.');
        if ((await this.call('auth/login', { method: 'POST', body: { email, password: ACCOUNT_PASSWORD } })).status !== 200) throw new Error('Synthetic login setup failed.');
        return this;
      },
      async revision() { return (await this.call('settings')).data.revision; },
    };
  }
  return { db, bindings, runtime, serviceFactory, browser, start,
    async close() { await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))); } };
}
