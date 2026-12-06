import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionController, authErrorMessage } from '../../client/src/auth/session-controller.js';
import { validateCredentials } from '../../client/src/auth/validation.js';

const a = { id: '11111111-1111-4111-8111-111111111111', email: 'fictional-a@example.test', status: 'active' };
const b = { ...a, id: '22222222-2222-4222-8222-222222222222', email: 'fictional-b@example.test' };
const token = 'a'.repeat(64), rotated = 'b'.repeat(64);
const password = 'Fictional secure password phrase';
const problem = (status, code) => Response.json({ error: { code, message: 'Safe synthetic error' } }, { status });
const privateResponse = (value = {}, user = a) => Response.json(value, { headers: { 'X-Workspace-User': user.id } });
const pending = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
function fixture({ authenticated = true, mode = true } = {}) {
  let user = a;
  const fetcher = vi.fn(async (url) => {
    if (url.endsWith('/capabilities')) return Response.json({ accountMode: mode });
    if (url.endsWith('/auth/me')) return authenticated ? Response.json({ user }) : problem(401, 'AUTH_REQUIRED');
    if (url.endsWith('/auth/csrf')) return Response.json({ csrfToken: token });
    if (url.endsWith('/auth/register')) return Response.json({ message: 'Continue to sign in.' });
    if (url.endsWith('/auth/login')) { authenticated = true; return Response.json({ user, csrfToken: rotated }); }
    if (url.endsWith('/auth/logout')) { authenticated = false; return new Response(null, { status: 204 }); }
    return privateResponse({ mode: 'account', revision: 'synthetic-revision' }, user);
  });
  const controller = createSessionController({ fetcher });
  return { controller, fetcher, switchUser() { user = b; }, setAnonymous() { authenticated = false; } };
}
afterEach(() => vi.unstubAllGlobals());

describe('session-scoped frontend transport', () => {
  it('verifies capability then identity then CSRF without requesting financial data', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/v1/capabilities', '/api/v1/auth/me', '/api/v1/auth/csrf']);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'authenticated', user: a });
    for (const [, options] of fetcher.mock.calls) expect(options).toMatchObject({ credentials: 'same-origin', cache: 'no-store' });
  });
  it('does not request CSRF or private data for an anonymous bootstrap', async () => {
    const { controller, fetcher } = fixture({ authenticated: false }); await controller.bootstrap();
    expect(controller.getSnapshot().phase).toBe('anonymous'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([false])('keeps legacy/public startup free of authentication calls', async (mode) => {
    const { controller, fetcher } = fixture({ mode }); await controller.bootstrap();
    expect(controller.getSnapshot().phase).toBe('legacy'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('fails closed for missing or malformed capability instead of probing a ledger', async () => {
    const { controller, fetcher } = fixture(); fetcher.mockResolvedValueOnce(Response.json({}));
    await controller.bootstrap(); expect(controller.getSnapshot().phase).toBe('error'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('keeps registration generic, separate, and unauthenticated', async () => {
    const { controller, fetcher } = fixture({ authenticated: false }); await controller.bootstrap();
    expect(await controller.register({ email: a.email, password })).toEqual({ message: 'Continue to sign in.' });
    expect(controller.getSnapshot().phase).toBe('anonymous');
    expect(fetcher.mock.calls.at(-1)[1].headers['X-CSRF-Token']).toBe(token);
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/auth/login'))).toBe(false);
  });
  it('uses rotated login CSRF and verified identity for revisioned financial writes', async () => {
    const { controller, fetcher } = fixture({ authenticated: false }); await controller.bootstrap();
    await controller.login({ email: a.email, password });
    await controller.getSnapshot().api.sendApi('invoices', 'POST', 'revision-123', { amountPaise: 12500 });
    const [url, options] = fetcher.mock.calls.at(-1);
    expect(url).toBe('/api/v1/invoices'); expect(options.headers.get('X-CSRF-Token')).toBe(rotated);
    expect(options.headers.get('X-Workspace-User')).toBe(a.id);
    expect(options.headers.get('X-Ledger-Revision')).toBe('revision-123');
    expect(JSON.parse(options.body)).toEqual({ amountPaise: 12500 });
    expect(options.credentials).toBe('same-origin');
  });
  it('re-fetches a token for a second form submission after a CSRF rejection', async () => {
    const { controller, fetcher } = fixture({ authenticated: false }); await controller.bootstrap();
    fetcher.mockResolvedValueOnce(Response.json({ csrfToken: token })).mockResolvedValueOnce(problem(403, 'CSRF_INVALID'));
    await expect(controller.login({ email: a.email, password })).rejects.toMatchObject({ status: 403 });
    await controller.login({ email: a.email, password });
    expect(controller.getSnapshot().phase).toBe('authenticated');
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/login'))).toHaveLength(2);
  });
  it('recovers an expired anonymous CSRF session by retrying only the safe GET', async () => {
    const { controller, fetcher } = fixture({ authenticated: false }); await controller.bootstrap();
    fetcher.mockResolvedValueOnce(problem(401, 'AUTH_REQUIRED'));
    await controller.login({ email: a.email, password });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/csrf'))).toHaveLength(2);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/login'))).toHaveLength(1);
  });
  it('hides and aborts all private state immediately when logout begins', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap(); const api = controller.getSnapshot().api;
    const delayed = pending(); fetcher.mockReturnValueOnce(delayed.promise);
    const request = api.requestApi('analysis'); const signal = fetcher.mock.calls.at(-1)[1].signal;
    const ended = controller.logout(); expect(controller.getSnapshot()).toMatchObject({ phase: 'signing-out', user: null, api: null });
    expect(signal.aborted).toBe(true); delayed.resolve(privateResponse({ private: 'old' }));
    await expect(request).rejects.toMatchObject({ name: 'AbortError' }); await ended;
    expect(controller.getSnapshot().phase).toBe('anonymous');
    await expect(api.requestApi('analysis')).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('also rejects a response whose JSON finishes after the account changes', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap(); const oldApi = controller.getSnapshot().api;
    const json = pending(); fetcher.mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ 'X-Workspace-User': a.id }), json: () => json.promise });
    const old = oldApi.requestApi('analysis'); await Promise.resolve(); await Promise.resolve();
    const oldEpoch = controller.getSnapshot().epoch; await controller.logout();
    await controller.login({ email: a.email, password }); json.resolve({ private: 'old' });
    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    expect(controller.getSnapshot().epoch).toBeGreaterThan(oldEpoch);
  });
  it('handles a private 401 by clearing identity and never replaying the mutation', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap(); fetcher.mockResolvedValueOnce(problem(401, 'AUTH_REQUIRED'));
    await expect(controller.getSnapshot().api.sendApi('invoices', 'POST', 'rev', {})).rejects.toMatchObject({ name: 'AbortError' });
    expect(controller.getSnapshot()).toMatchObject({ phase: 'anonymous', api: null, user: null });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/invoices'))).toHaveLength(1);
  });
  it('revalidates CSRF_INVALID without replaying a financial mutation', async () => {
    const code = 'CSRF_INVALID';
    const { controller, fetcher } = fixture(); await controller.bootstrap(); fetcher.mockResolvedValueOnce(problem(403, code));
    await expect(controller.getSnapshot().api.sendApi('expenses', 'POST', 'rev', {})).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe('authenticated'));
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/expenses'))).toHaveLength(1);
  });
  it('rejects data for a different verified principal and requires sign-in', async () => {
    const fixtureA = fixture(); const { controller, fetcher } = fixtureA; await controller.bootstrap();
    const oldApi = controller.getSnapshot().api; fixtureA.switchUser();
    await expect(oldApi.requestApi('analysis')).rejects.toMatchObject({ name: 'AbortError' });
    expect(controller.getSnapshot()).toMatchObject({ phase: 'anonymous', user: null, api: null });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/analysis'))).toHaveLength(1);
  });
  it('clears a changed-workspace rejection without replaying the mutation or loading the next account', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap();
    fetcher.mockResolvedValueOnce(problem(403, 'WORKSPACE_CHANGED'));
    await expect(controller.getSnapshot().api.sendApi('expenses', 'POST', 'rev', {})).rejects.toMatchObject({ name: 'AbortError' });
    expect(controller.getSnapshot()).toMatchObject({ phase: 'anonymous', user: null, api: null });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('fails closed without a principal response header and does not loop', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap(); fetcher.mockResolvedValueOnce(Response.json({ private: true }));
    await expect(controller.getSnapshot().api.requestApi('analysis')).rejects.toMatchObject({ name: 'AbortError' });
    expect(controller.getSnapshot()).toMatchObject({ phase: 'error', api: null, user: null }); expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it.each([[403, 'FORBIDDEN'], [409, 'STALE_LEDGER'], [429, 'AUTH_RATE_LIMIT'], [503, 'AUTH_UNAVAILABLE']])('preserves %s failures without retry', async (status, code) => {
    const { controller, fetcher } = fixture(); await controller.bootstrap(); fetcher.mockResolvedValueOnce(problem(status, code));
    await expect(controller.getSnapshot().api.sendApi('invoices', 'POST', 'rev', {})).rejects.toMatchObject({ status, code });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('keeps the workspace hidden when server logout is unconfirmed', async () => {
    const { controller, fetcher } = fixture(); await controller.bootstrap();
    fetcher.mockResolvedValueOnce(Response.json({ csrfToken: token })).mockResolvedValueOnce(problem(503, 'AUTH_UNAVAILABLE'));
    await controller.logout(); expect(controller.getSnapshot()).toMatchObject({ phase: 'logout-error', user: null, api: null });
    await controller.logout(); expect(controller.getSnapshot().phase).toBe('anonymous');
    await controller.login({ email: a.email, password }); expect(controller.getSnapshot().notice).toBe('');
  });
  it('locks other tabs before logout completes and exchanges no identities or tokens', async () => {
    const channels = [];
    class Channel { constructor() { channels.push(this); } close() {} postMessage(message) { for (const peer of channels) if (peer !== this) peer.onmessage?.({ data: message }); } }
    vi.stubGlobal('BroadcastChannel', Channel);
    const first = fixture(), second = fixture(); const stopA = first.controller.connect(), stopB = second.controller.connect();
    await first.controller.bootstrap(); await second.controller.bootstrap();
    const delayed = pending(); first.fetcher.mockReturnValueOnce(delayed.promise);
    const ended = first.controller.logout(); expect(second.controller.getSnapshot()).toMatchObject({ phase: 'remote-signout', user: null, api: null });
    delayed.resolve(Response.json({ csrfToken: token })); await ended;
    expect(second.controller.getSnapshot().phase).toBe('anonymous'); stopA(); stopB();
  });
  it('does not let a superseded bootstrap overwrite current state', async () => {
    const { controller, fetcher } = fixture(); const delayed = pending(); fetcher.mockReturnValueOnce(delayed.promise);
    const first = controller.bootstrap(); await controller.bootstrap(); delayed.resolve(Response.json({ accountMode: false })); await first;
    expect(controller.getSnapshot().phase).toBe('authenticated');
  });
  it('still verifies sessions when the browser blocks BroadcastChannel', async () => {
    vi.stubGlobal('BroadcastChannel', class { constructor() { throw new Error('Synthetic browser restriction'); } });
    const { controller } = fixture(); const disconnect = controller.connect();
    await controller.bootstrap(); expect(controller.getSnapshot().phase).toBe('authenticated'); disconnect();
  });
});

describe('browser credential validation and safe errors', () => {
  it('normalizes email without removing aliases or changing the password', () => {
    const raw = '  Fictional.User+Ledger@Example.Test  ';
    expect(validateCredentials({ email: raw, password })).toEqual({ fields: {}, values: { email: 'fictional.user+ledger@example.test', password } });
  });
  it.each(['short', ' '.repeat(15), 'a'.repeat(129), '\ud800'.repeat(15)])('rejects invalid passwords without fetching', (value) => {
    expect(validateCredentials({ email: a.email, password: value }).fields.password).toBeTruthy();
  });
  it('requires registration confirmation and a valid email', () => {
    expect(validateCredentials({ email: 'bad', password, confirmPassword: 'wrong' }, true).fields).toHaveProperty('confirmPassword');
    expect(validateCredentials({ email: 'bad', password }).fields).toHaveProperty('email');
  });
  it('gives actionable bounded rate-limit and outage feedback', () => {
    expect(authErrorMessage({ status: 429, retryAfter: 60 })).toContain('60 seconds');
    expect(authErrorMessage({ status: 503 })).toContain('temporarily unavailable');
  });
});
