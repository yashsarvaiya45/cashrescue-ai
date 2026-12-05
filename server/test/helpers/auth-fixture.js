import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import session from 'express-session';
import { createApp } from '../../src/app.js';
import { IdentityError } from '../../src/auth/identity.js';
import { createSessionAuth } from '../../src/auth/session-auth.js';
import { LedgerError } from '../../src/ledger/errors.js';
import { createAccountLedgerService } from '../../src/ledger/account-service.js';

export const TEST_SECRET = 'r4c-synthetic-session-secret-for-tests-only-123456789';
export const TEST_ORIGIN = 'http://127.0.0.1:5174';
export const TEST_PASSWORD = 'R4C fictional password phrase';

export async function authFixture(options = {}) {
  let time = Date.now();
  const sessions = new Map(), records = new Map(), tombstones = new Map(), counters = new Map();
  const faults = { store: false, save: false, destroy: false, users: false, revocations: false, limiter: false, provision: false };
  const provisioned = new Map();
  class TestStore extends session.Store {
    // Deliberately retain expired documents to test server enforcement despite TTL lag.
    get(sid, cb) { cb(faults.store ? new Error('Synthetic private store error') : null, structuredClone(sessions.get(sid) ?? null)); }
    set(sid, value, cb) {
      if (faults.store || faults.save) return cb(new Error('Synthetic private store error'));
      sessions.set(sid, JSON.parse(JSON.stringify(value))); cb();
    }
    destroy(sid, cb) {
      if (faults.store || faults.destroy) return cb(new Error('Synthetic private store error'));
      sessions.delete(sid); cb();
    }
  }
  const users = {
    async create({ email, passwordHash }) {
      if (faults.users) throw new Error('Synthetic private user error');
      if (records.has(email)) throw new IdentityError('DUPLICATE_EMAIL', 'Synthetic duplicate');
      const user = { _id: randomUUID(), email, passwordHash, status: 'active', authVersion: 0,
        createdAt: new Date(time), updatedAt: new Date(time) };
      records.set(email, user);
      return { ...user };
    },
    async findCredentialsByEmail(email) {
      if (faults.users) throw new Error('Synthetic private user error');
      return structuredClone(records.get(email) ?? null);
    },
    async findIdentityById(id) {
      if (faults.users) throw new Error('Synthetic private user error');
      const user = [...records.values()].find(({ _id }) => _id === id);
      if (!user) return null;
      const { passwordHash, ...safe } = user;
      return structuredClone(safe);
    },
  };
  const revocations = {
    async isRevoked(sid) {
      if (faults.revocations) throw new Error('Synthetic revocation error');
      return (tombstones.get(sid) ?? 0) > time;
    },
    async revoke(sid, expires) {
      if (faults.revocations) throw new Error('Synthetic revocation error');
      tombstones.set(sid, expires);
    },
  };
  const limiter = {
    async edge() { if (faults.limiter) throw new Error('Synthetic private limiter error'); },
    async credentials(ip, email) {
      if (faults.limiter) throw new Error('Synthetic private limiter error');
      for (const key of ['ip:' + ip, 'email:' + email]) {
        const count = (counters.get(key) ?? 0) + 1;
        counters.set(key, count);
        if (count > (options.limit ?? 100)) {
          const error = new LedgerError(429, 'AUTH_RATE_LIMIT', 'Too many authentication attempts. Try again later.');
          error.retryAfter = 60; throw error;
        }
      }
    },
  };
  const authentication = createSessionAuth({
    origin: TEST_ORIGIN, secret: TEST_SECRET, store: new TestStore(), users, revocations, limiter,
    now: () => time,
    provisionOwner: async (id) => {
      if (faults.provision) throw new Error('Synthetic provision error');
      if (!provisioned.has(id)) provisioned.set(id, {
        revision: randomUUID(), business: { id: randomUUID(), name: 'Fictional business', currency: 'INR',
          openingBalancePaise: 0, forecastStartDate: '2026-11-01' }, invoices: [], expenses: [],
      });
    },
    ...options.runtime,
  });
  const runtime = Object.freeze({ ...authentication, createLedgerServiceForUser(ownerId) {
    return createAccountLedgerService({ requiresRevision: true,
      async read() {
        if (!provisioned.has(ownerId)) throw Object.assign(new Error('Synthetic missing ledger'), { code: 'OWNED_LEDGER_NOT_FOUND' });
        return structuredClone(provisioned.get(ownerId));
      },
      async replace(expected, next) {
        if (provisioned.get(ownerId)?.revision !== expected) return false;
        provisioned.set(ownerId, structuredClone(next)); return true;
      },
    });
  } });
  const servers = [];
  async function start(mode = 'account') {
    const server = createApp({ mode, accountRuntime: runtime }).listen(0, '127.0.0.1');
    servers.push(server); await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  const base = await start();
  function browser(initialCookie = '') {
    let cookie = initialCookie, csrfToken;
    return {
      get cookie() { return cookie; },
      get token() { return csrfToken; },
      async call(path, { method = 'GET', body, csrf = true, token, origin = TEST_ORIGIN, url = base } = {}) {
        const response = await fetch(url + '/api/v1/' + path, {
          method, headers: {
            ...(cookie && { Cookie: cookie }), ...(origin && { Origin: origin }),
            ...(body !== undefined && { 'Content-Type': 'application/json' }),
            ...(csrf && (token ?? csrfToken) && { 'X-CSRF-Token': token ?? csrfToken }),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const cookies = response.headers.getSetCookie();
        if (cookies.length) cookie = cookies.at(-1).split(';')[0];
        const data = response.status === 204 ? null : await response.json();
        if (data?.csrfToken) csrfToken = data.csrfToken;
        return { status: response.status, data, cookies, headers: response.headers };
      },
      async csrf() { return this.call('auth/csrf'); },
      async register(email = 'fictional.owner@example.test', password = TEST_PASSWORD) {
        return this.call('auth/register', { method: 'POST', body: { email, password } });
      },
      async login(email = 'fictional.owner@example.test', password = TEST_PASSWORD) {
        return this.call('auth/login', { method: 'POST', body: { email, password } });
      },
    };
  }
  return {
    runtime, browser, start, records, sessions, tombstones, counters, provisioned, faults,
    advance(ms) { time += ms; },
    async close() { await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))); },
  };
}
