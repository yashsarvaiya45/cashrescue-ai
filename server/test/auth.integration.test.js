import { afterEach, describe, expect, it } from 'vitest';
import { ABSOLUTE_MS, IDLE_MS, PREAUTH_MS } from '../src/auth/security.js';
import { sessionCookieOptions } from '../src/auth/session-auth.js';
import { authFixture, TEST_PASSWORD } from './helpers/auth-fixture.js';

const fixtures = [];
async function setup(options) { const fixture = await authFixture(options); fixtures.push(fixture); return fixture; }
async function signedIn(fixture) {
  const browser = fixture.browser();
  expect((await browser.csrf()).status).toBe(200);
  expect((await browser.register()).status).toBe(200);
  expect((await browser.login()).status).toBe(200);
  return browser;
}
afterEach(async () => { await Promise.all(fixtures.splice(0).map((fixture) => fixture.close())); });

describe('local session authentication through HTTP', () => {
  it('registers with normalized email, hides duplicates and hashes, and does not auto-login', async () => {
    const fixture = await setup();
    const browser = fixture.browser(); await browser.csrf();
    const created = await browser.register(' Fictional.Owner@EXAMPLE.TEST ');
    const duplicate = await browser.register('fictional.owner@example.test');
    expect(created.status).toBe(200);
    expect(duplicate.status).toBe(created.status);
    expect(duplicate.data).toEqual(created.data);
    expect(fixture.records.size).toBe(1);
    expect((await browser.call('auth/me')).status).toBe(401);
    const stored = fixture.records.get('fictional.owner@example.test');
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(created.data)).not.toContain(stored.passwordHash);
    expect(fixture.provisioned.size).toBe(0);
  });

  it('rotates SID and CSRF token, establishes safe identity, and provisions idempotently', async () => {
    const fixture = await setup();
    const browser = fixture.browser(); await browser.csrf(); await browser.register();
    const oldCookie = browser.cookie, oldToken = browser.token;
    const login = await browser.login();
    expect(login.status).toBe(200);
    expect(browser.cookie).not.toBe(oldCookie);
    expect(browser.token).not.toBe(oldToken);
    expect(login.data.user).not.toHaveProperty('passwordHash');
    expect(login.data.user).not.toHaveProperty('authVersion');
    const me = await browser.call('auth/me');
    expect(me.data.user).toEqual(login.data.user);
    expect((await fixture.browser(oldCookie).call('auth/me')).status).toBe(401);
    expect(fixture.provisioned.has(login.data.user.id)).toBe(true);
    await browser.login();
    expect(fixture.provisioned.size).toBe(1);
  });

  it('issues host-only HttpOnly SameSite cookies and configures Secure for HTTPS', async () => {
    const fixture = await setup();
    const result = await fixture.browser().csrf();
    expect(result.cookies[0]).toContain('HttpOnly');
    expect(result.cookies[0]).toContain('SameSite=Lax');
    expect(result.cookies[0]).toContain('Path=/');
    expect(result.cookies[0]).not.toMatch(/Domain=|; Secure/);
    expect(sessionCookieOptions('https://127.0.0.1:3443')).toMatchObject({ secure: true, httpOnly: true, sameSite: 'lax', path: '/' });
  });

  it('refuses HTTP when the configured account origin requires HTTPS', async () => {
    const fixture = await setup({ runtime: { origin: 'https://127.0.0.1:3443' } });
    const result = await fixture.browser().csrf();
    expect(result.status).toBe(403);
    expect(result.data.error.code).toBe('AUTH_HTTPS');
    expect(result.cookies).toEqual([]);
    expect(fixture.sessions.size).toBe(0);
  });

  it('does not create an anonymous session for an unauthenticated current-user request', async () => {
    const fixture = await setup();
    const result = await fixture.browser().call('auth/me');
    expect(result.status).toBe(401);
    expect(result.cookies).toEqual([]);
    expect(fixture.sessions.size).toBe(0);
  });

  it('returns identical errors for wrong password, nonexistent user and disabled account', async () => {
    const fixture = await setup();
    const browser = fixture.browser(); await browser.csrf(); await browser.register();
    const wrong = await browser.login(undefined, 'A different fictional password');
    const missing = await browser.login('missing@example.test');
    fixture.records.get('fictional.owner@example.test').status = 'disabled';
    const disabled = await browser.login();
    expect(wrong.status).toBe(401);
    expect(missing.data).toEqual(wrong.data);
    expect(disabled.data).toEqual(wrong.data);
    expect(fixture.provisioned.size).toBe(0);
    expect((await browser.call('auth/me')).status).toBe(401);
  });

  it('rejects absent, wrong-session and missing-origin CSRF mutations before credentials', async () => {
    const fixture = await setup();
    const a = fixture.browser(), b = fixture.browser(); await a.csrf(); await b.csrf();
    expect((await a.call('auth/register', { method: 'POST', csrf: false, body: { email: 'a@example.test', password: TEST_PASSWORD } })).status).toBe(403);
    expect((await b.call('auth/register', { method: 'POST', token: a.token, body: {} })).data.error.code).toBe('CSRF_INVALID');
    expect((await b.call('auth/register', { method: 'POST', csrf: false, body: {} })).data.error.code).toBe('CSRF_INVALID');
    expect((await a.call('auth/register', { method: 'POST', origin: null, body: {} })).data.error.code).toBe('AUTH_ORIGIN');
    expect((await a.call('auth/register', { method: 'POST', origin: 'http://127.0.0.1:9999', body: {} })).status).toBe(403);
    expect((await a.call('auth/login', { method: 'POST', csrf: false, body: {} })).status).toBe(403);
    expect((await a.call('auth/logout', { method: 'POST', csrf: false })).status).toBe(403);
    expect(fixture.records.size).toBe(0);
    expect(fixture.counters.size).toBe(0);
  });

  it('rejects invalid credential and forged owner payloads without creating users', async () => {
    const fixture = await setup();
    const browser = fixture.browser(); await browser.csrf();
    expect((await browser.register('invalid', TEST_PASSWORD)).status).toBe(400);
    expect((await browser.register('fictional@example.test', 'short')).status).toBe(400);
    expect((await browser.call('auth/register', { method: 'POST', body: { email: 'fictional@example.test', password: TEST_PASSWORD, ownerId: 'forged' } })).status).toBe(400);
    expect(fixture.records.size).toBe(0);
  });

  it('logs out and rejects replay even if an in-flight request restores an old session document', async () => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    const cookie = browser.cookie;
    const snapshot = [...fixture.sessions.entries()].find(([, value]) => value.auth);
    expect((await browser.call('auth/logout', { method: 'POST' })).status).toBe(204);
    expect((await browser.call('auth/me')).status).toBe(401);
    fixture.sessions.set(snapshot[0], snapshot[1]); // Simulate a delayed old save.
    expect((await fixture.browser(cookie).call('auth/me')).status).toBe(401);
  });

  it('enforces idle expiry independently of database TTL cleanup', async () => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    fixture.advance(IDLE_MS - 1);
    expect((await browser.call('auth/me')).status).toBe(200);
    fixture.advance(IDLE_MS);
    expect((await browser.call('auth/me')).status).toBe(401);
  });

  it('enforces absolute lifetime despite repeated activity', async () => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    for (let elapsed = 0; elapsed < ABSOLUTE_MS - IDLE_MS / 2; elapsed += IDLE_MS / 2) {
      fixture.advance(IDLE_MS / 2);
      expect((await browser.call('auth/me')).status).toBe(200);
    }
    fixture.advance(IDLE_MS / 2);
    expect((await browser.call('auth/me')).status).toBe(401);
  });

  it('expires pre-login sessions and requires a new token', async () => {
    const fixture = await setup(); const browser = fixture.browser(); await browser.csrf();
    fixture.advance(PREAUTH_MS);
    expect((await browser.register()).status).toBe(401);
    expect(fixture.records.size).toBe(0);
  });

  it.each(['disabled', 'version'])('revokes authenticated access on %s change', async (change) => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    const user = fixture.records.get('fictional.owner@example.test');
    if (change === 'disabled') user.status = 'disabled'; else user.authVersion += 1;
    expect((await browser.call('auth/me')).status).toBe(401);
  });

  it('enforces normalized account throttles across browser sessions and app instances', async () => {
    const fixture = await setup({ limit: 2 });
    const a = fixture.browser(); await a.csrf();
    await a.login('fictional@example.test');
    const second = await fixture.start();
    const b = fixture.browser(); await b.csrf();
    await b.login('FICTIONAL@example.test');
    const limited = await b.call('auth/login', { method: 'POST', url: second, body: { email: ' Fictional@example.test ', password: TEST_PASSWORD } });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(fixture.counters.get('email:fictional@example.test')).toBe(2);
  });

  it.each(['store', 'users', 'revocations', 'limiter', 'provision'])('fails closed on %s outage without leaking details', async (fault) => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    fixture.faults[fault] = true;
    const response = fault === 'provision' ? await browser.login() : await browser.call('auth/me');
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.data)).not.toMatch(/Synthetic|passwordHash|mongodb/);
  });

  it('does not report login success when the rotated session cannot be saved', async () => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    fixture.faults.save = true;
    const response = await browser.login();
    expect(response.status).toBe(503);
    expect(response.data.error.code).toBe('AUTH_UNAVAILABLE');
    fixture.faults.save = false;
    expect((await browser.call('auth/me')).status).toBe(401);
  });

  it('retains logout revocation if session-document deletion fails', async () => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    const oldCookie = browser.cookie;
    fixture.faults.destroy = true;
    expect((await browser.call('auth/logout', { method: 'POST' })).status).toBe(503);
    fixture.faults.destroy = false;
    expect((await fixture.browser(oldCookie).call('auth/me')).status).toBe(401);
  });

  it('keeps account reset and the synthetic sandbox disabled for an authenticated owner', async () => {
    const fixture = await setup(); const browser = await signedIn(fixture);
    expect((await browser.call('settings')).status).toBe(200);
    expect((await browser.call('demo/reset', { method: 'POST' })).data.error.code).toBe('RESET_DISABLED');
    expect((await browser.call('sandbox')).data.error.code).toBe('SANDBOX_DISABLED');
  });

  it('does not mount authentication or use injected account stores in public demo', async () => {
    const fixture = await setup(); const url = await fixture.start('public-demo');
    const browser = fixture.browser();
    for (const path of ['auth/csrf', 'auth/me', 'auth/login', 'auth/register', 'auth/logout']) {
      expect((await browser.call(path, { url })).status).toBe(404);
    }
    expect((await browser.call('sandbox', { url, origin: null })).status).toBe(200);
    expect(fixture.sessions.size).toBe(0);
    expect(fixture.provisioned.size).toBe(0);
  });
});
