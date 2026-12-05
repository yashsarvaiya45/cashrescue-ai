import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ABSOLUTE_MS, IDLE_MS } from '../src/auth/security.js';
import { createAuthAtlasHarness } from './helpers/auth-atlas-harness.js';
import { sanitizedAtlasError } from './helpers/auth-atlas-safety.js';

// Default tests do not load .env, connect to Atlas, or initialize any runtime.
const enabled = process.env.CASHRESCUE_RUN_MONGO_AUTH_TESTS === '1';
describe.skipIf(!enabled)('isolated real Atlas authentication (explicit opt-in)', () => {
  let h, primary, mainId, raceBrowser;
  beforeAll(async () => {
    try { h = createAuthAtlasHarness(); await h.open(); }
    catch (error) { throw sanitizedAtlasError(error); }
  }, 60_000);
  beforeEach(async () => { try { await h.verifyAll(); } catch (error) { throw sanitizedAtlasError(error); } });
  afterAll(async () => {
    try { if (h) await h.close(); } catch (error) { throw sanitizedAtlasError(error); }
  }, 180_000);
  function live(name, operation) {
    it(name, async () => { try { await operation(); } catch (error) { throw sanitizedAtlasError(error); } }, 60_000);
  }
  async function login(label = 'primary') {
    const browser = h.browser();
    expect((await browser.csrf()).status).toBe(200);
    expect((await browser.login(label)).status).toBe(200);
    return browser;
  }

  live('A: synthetic registration is persisted in the isolated User collection', async () => {
    primary = h.browser(); expect((await primary.csrf()).status).toBe(200);
    const response = await primary.register(); expect(response.status).toBe(200);
    const stored = await h.user();
    expect(Boolean(stored && stored.email === h.email('primary'))).toBe(true);
    mainId = stored._id;
    expect(await h.native('userModel').countDocuments({ email: h.email('primary') })).toBe(1);
  });
  live('B: actual unique email index rejects a normalized duplicate with E11000', async () => {
    const indexes = await h.native('userModel').listIndexes().toArray();
    expect(indexes.some(({ key, unique, name }) => key.email === 1 && unique === true && name === 'unique_user_email')).toBe(true);
    const original = await h.user(); let code;
    try { await h.bindings.userModel.create({ email: ' ' + h.email('primary').toUpperCase() + ' ', passwordHash: original.passwordHash }); }
    catch (error) { code = error.code; }
    expect(code).toBe(11000);
    expect(await h.native('userModel').countDocuments({ email: h.email('primary') })).toBe(1);
  });
  live('C: persisted password is Argon2id and plaintext/hash never appears in the profile DTO', async () => {
    const stored = await h.user();
    expect(typeof stored.passwordHash === 'string' && stored.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(Object.hasOwn(stored, 'password')).toBe(false);
    expect(JSON.stringify(stored).includes(h.password)).toBe(false);
    const ordinary = await h.bindings.userModel.findById(mainId).lean();
    expect(Object.hasOwn(ordinary, 'passwordHash')).toBe(false);
  });
  live('D: authenticated session persists across client disconnect/reconnect', async () => {
    expect((await primary.login()).status).toBe(200);
    const beforeCookie = primary.cookie, key = h.sessionKey(beforeCookie);
    expect(Boolean(await h.native('sessions').findOne({ _id: key }))).toBe(true);
    await h.reconnect();
    expect(Boolean(await h.native('sessions').findOne({ _id: key }))).toBe(true);
    const me = await primary.request('auth/me');
    expect(me.status).toBe(200); expect(me.data.user.id === mainId).toBe(true);
    expect(Object.hasOwn(me.data.user, 'passwordHash')).toBe(false);
  });
  live('E: login rotates SID/token and rejects the previous cookie', async () => {
    const oldCookie = primary.cookie, oldToken = primary.token;
    expect((await primary.login()).status).toBe(200);
    expect(primary.cookie === oldCookie).toBe(false); expect(primary.token === oldToken).toBe(false);
    expect(Boolean(await h.native('revocations').findOne({ _id: h.sessionKey(oldCookie) }))).toBe(true);
    expect((await h.browser(oldCookie).request('auth/me')).status).toBe(401);
  });
  live('F: logout revocation survives reconnect and denies a restored stale session', async () => {
    const oldCookie = primary.cookie, key = h.sessionKey(oldCookie);
    const oldSession = await h.native('sessions').findOne({ _id: key });
    expect((await primary.request('auth/logout', { method: 'POST' })).status).toBe(204);
    await h.reconnect();
    expect(Boolean(await h.native('revocations').findOne({ _id: key }))).toBe(true);
    expect(await h.native('sessions').findOne({ _id: key })).toBeNull();
    // A synthetic stale save in this owned namespace makes tombstone behavior
    // observable: absence of a session document alone is not sufficient proof.
    await h.native('sessions').insertOne(oldSession);
    expect((await h.browser(oldCookie).request('auth/me')).status).toBe(401);
    expect(await h.native('sessions').findOne({ _id: key })).toBeNull();
  });
  live('G: disabled-user and authVersion changes invalidate stored authentication', async () => {
    for (const kind of ['disabled', 'version']) {
      const browser = await login();
      const mutation = kind === 'disabled' ? { $set: { status: 'disabled' } } : { $inc: { authVersion: 1 } };
      await h.native('userModel').updateOne({ _id: mainId, email: h.email('primary') }, mutation);
      expect((await browser.request('auth/me')).status).toBe(401);
      if (kind === 'disabled') await h.native('userModel').updateOne({ _id: mainId, email: h.email('primary') }, { $set: { status: 'active' } });
    }
  });
  live('H: idle and absolute expiry reject documents not eligible for TTL deletion', async () => {
    for (const kind of ['idle', 'absolute']) {
      const browser = await login(), key = h.sessionKey(browser.cookie);
      const record = await h.native('sessions').findOne({ _id: key }), value = JSON.parse(record.session), now = Date.now();
      value.auth.authenticatedAt = now - (kind === 'absolute' ? ABSOLUTE_MS + 1_000 : IDLE_MS + 60_000);
      value.auth.lastSeenAt = kind === 'idle' ? now - IDLE_MS - 1_000 : now;
      const future = new Date(now + IDLE_MS); value.cookie.expires = future.toISOString();
      await h.native('sessions').updateOne({ _id: key }, { $set: { session: JSON.stringify(value), expires: future } });
      const stillStored = await h.native('sessions').findOne({ _id: key });
      expect(Boolean(stillStored && stillStored.expires > new Date())).toBe(true);
      expect((await browser.request('auth/me')).status).toBe(401);
    }
  });
  live('I: persisted account throttle survives reconnect with no memory fallback', async () => {
    const label = 'limited', email = h.email(label);
    for (let index = 0; index < 10; index++) await h.limiter().credentials('fictional-limit-ip-' + index, email);
    const key = h.accountLimitKey(label);
    expect((await h.native('rateLimits').findOne({ key })).points).toBe(10);
    await h.reconnect();
    expect((await h.native('rateLimits').findOne({ key })).points).toBe(10);
    let code;
    try { await h.limiter().credentials('fictional-new-limit-ip', email); } catch (error) { code = error.code; }
    expect(code).toBe('AUTH_RATE_LIMIT');
  });
  live('J: concurrent registration/login preserves uniqueness, separate sessions and owner-scoped ledgers', async () => {
    const a = h.browser(), b = h.browser();
    await Promise.all([a.csrf(), b.csrf()]);
    const registrations = await Promise.allSettled([a.register('race'), b.register('race')]);
    expect(registrations.every((result) => result.status === 'fulfilled' && result.value.status === 200)).toBe(true);
    expect(await h.native('userModel').countDocuments({ email: h.email('race') })).toBe(1);
    const logins = await Promise.allSettled([a.login('race'), b.login('race')]);
    expect(logins.every((result) => result.status === 'fulfilled' && result.value.status === 200)).toBe(true);
    const user = await h.user('race');
    expect(a.cookie === b.cookie).toBe(false);
    expect((await a.request('auth/me')).data.user.id === user._id).toBe(true);
    expect((await b.request('auth/me')).data.user.id === user._id).toBe(true);
    expect(await h.native('ownerLedgerModel').countDocuments({ ownerId: user._id })).toBe(1);
    const mainLedger = await h.native('ownerLedgerModel').findOne({ ownerId: mainId });
    const raceLedger = await h.native('ownerLedgerModel').findOne({ ownerId: user._id });
    expect(mainLedger._id === raceLedger._id).toBe(false);
    const indexes = await h.native('ownerLedgerModel').listIndexes().toArray();
    expect(indexes.some(({ key, unique, partialFilterExpression }) => key.ownerId === 1 && unique === true
      && partialFilterExpression?.ownerId?.$type === 'string')).toBe(true);
    raceBrowser = a;
  });
  live('K: simulated session/user/limiter/save failures return sanitized fail-closed responses', async () => {
    for (const [role, method] of [['sessions', 'findOne'], ['rateLimits', 'findOneAndUpdate'], ['userModel', 'findOne'], ['sessions', 'updateOne']]) {
      const collection = h.native(role), original = collection[method];
      collection[method] = async () => { throw new Error('Synthetic private storage failure'); };
      try {
        const response = await raceBrowser.request('auth/me');
        expect(response.status).toBe(503); expect(response.data.error.code).toBe('AUTH_UNAVAILABLE');
        expect(/Synthetic|mongodb|passwordHash/.test(JSON.stringify(response.data))).toBe(false);
      } finally { collection[method] = original; }
    }
    expect((await raceBrowser.request('auth/me')).status).toBe(200);
  });
  live('L: public demo never uses auth storage and financial HTTP requires a verified owner', async () => {
    const anonymous = h.browser();
    for (const [path, method] of [['settings', 'GET'], ['invoices', 'GET'], ['analysis', 'GET'], ['expenses', 'POST'], ['ai/explanation', 'POST']]) {
      const response = await anonymous.request(path, { method });
      expect(response.status).toBe(401); expect(response.data.error.code).toBe('AUTH_REQUIRED');
    }
    expect((await raceBrowser.request('settings')).status).toBe(200);
    expect((await raceBrowser.request('demo/reset', { method: 'POST' })).data.error.code).toBe('RESET_DISABLED');
    const publicBase = await h.publicApp(), before = h.commandCount;
    for (const [path, method] of [['auth/csrf', 'GET'], ['auth/me', 'GET'], ['auth/register', 'POST'], ['auth/login', 'POST'], ['auth/logout', 'POST']]) {
      const response = await fetch(publicBase + '/api/v1/' + path, { method, headers: { Origin: publicBase }, signal: AbortSignal.timeout(5_000) });
      expect(response.status).toBe(404); await response.arrayBuffer();
    }
    const sandbox = await fetch(publicBase + '/api/v1/sandbox');
    expect(sandbox.status).toBe(200); await sandbox.arrayBuffer();
    expect(h.commandCount).toBe(before);
  });
});
