// @vitest-environment jsdom
import { StrictMode, act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Application } from '../../client/src/Application.jsx';
import { useApi, WorkspacePausedContext } from '../../client/src/auth/ApiContext.jsx';
import { Modal } from '../../client/src/components/Modal.jsx';
import { createSessionController } from '../../client/src/auth/session-controller.js';
import { AuthPage } from '../../client/src/auth/AuthPages.jsx';

const a = { id: '11111111-1111-4111-8111-111111111111', email: 'fictional-a@example.test', status: 'active' };
const b = { ...a, id: '22222222-2222-4222-8222-222222222222', email: 'fictional-b@example.test' };
const csrfToken = 'a'.repeat(64), password = 'Fictional secure password phrase';
let root, host;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, '', '#overview');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); delete globalThis.IS_REACT_ACT_ENVIRONMENT; });
async function render(element) { await act(async () => root.render(element)); }
async function fill(id, value) {
  const input = document.getElementById(id);
  await act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function submit() { await act(async () => document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
async function navigate(hash) { await act(() => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); }); }
function runtime({ authenticated = false, legacy = false, publicDemo = false, pauseIdentity = false } = {}) {
  let user = a, resolveIdentity;
  const fetcher = vi.fn(async (url) => {
    if (url.endsWith('/capabilities')) return Response.json({ accountMode: !legacy && !publicDemo, publicDemo });
    if (url.endsWith('/auth/me')) {
      if (pauseIdentity) { pauseIdentity = false; return new Promise((resolve) => { resolveIdentity = resolve; }); }
      return authenticated ? Response.json({ user }) : Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 });
    }
    if (url.endsWith('/auth/csrf')) return Response.json({ csrfToken });
    if (url.endsWith('/auth/register')) return Response.json({ message: 'Continue to sign in.' });
    if (url.endsWith('/auth/login')) { authenticated = true; return Response.json({ user, csrfToken }); }
    if (url.endsWith('/auth/logout')) { authenticated = false; return new Response(null, { status: 204 }); }
    return Response.json({ business: user.email }, { headers: { 'X-Workspace-User': user.id } });
  });
  return { controller: createSessionController({ fetcher }), fetcher, release() { resolveIdentity(Response.json({ user })); },
    switchUser() { user = b; }, expire() { authenticated = false; } };
}
function Workspace({ user, onLogout }) {
  const { requestApi } = useApi();
  const [data, setData] = useState('');
  const [draft, setDraft] = useState('');
  useEffect(() => { if (user) requestApi('analysis').then((value) => setData(value.business)).catch(() => {}); }, [requestApi, user]);
  return <main><h1>Protected workspace</h1><span>{user?.email || 'Legacy workspace'}</span><output>{data}</output>
    <input aria-label="Private draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
    <button onClick={onLogout}>Sign out</button><button onClick={() => requestApi('analysis').catch(() => {})}>Refresh data</button></main>;
}

describe('authentication pages', () => {
  it('labels the fictional preview and provides working footer destinations', async () => {
    window.history.replaceState(null, '', '/');
    const fixture = runtime({ publicDemo: true });
    await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    const preview = host.querySelector('#product-preview');
    expect(preview.textContent).toContain('13 November–12 December 2026');
    expect(preview.querySelector('img').alt).toContain('fictional Copper Kite');
    expect(preview.querySelector('figcaption a').hash).toBe('#overview');
    const fullSize = preview.querySelector('a[target="_blank"]');
    expect(fullSize.href).toBe(preview.querySelector('img').src);
    expect(fullSize.rel).toContain('noopener');
    expect(host.textContent).toContain('The public demo uses template-based explanations.');
    const footer = host.querySelector('nav[aria-label="Footer navigation"]');
    for (const link of footer.querySelectorAll('a')) {
      expect(host.querySelector(link.hash)).toBeTruthy();
      await navigate(link.hash.slice(1));
      expect(document.activeElement.id).toBe(link.hash.slice(1));
    }
    expect(fixture.fetcher).toHaveBeenCalledTimes(1);
  });
  it('opens the public landing page before fetching financial data and enters the sandbox via Try Demo', async () => {
    window.history.replaceState(null, '', '/');
    const fixture = runtime({ publicDemo: true });
    const analysis = { mode: 'public-demo' };
    const ledger = { business: { name: 'Fictional sandbox' } };
    const financialFetch = vi.fn(async (url) => Response.json(url.endsWith('/sandbox') ? { analysis, ledger } : analysis));
    vi.stubGlobal('fetch', financialFetch);
    function Sandbox() {
      const { loadWorkspace } = useApi();
      const [name, setName] = useState('');
      useEffect(() => { void loadWorkspace(new AbortController().signal).then(({ ledger }) => setName(ledger.business.name)); }, [loadWorkspace]);
      return <h1>{name}</h1>;
    }
    await render(<Application sessionController={fixture.controller} Workspace={Sandbox} />);
    expect(financialFetch).not.toHaveBeenCalled();
    expect(host.querySelector('a[href="#register"]')).toBeNull();
    for (const link of host.querySelector('nav').querySelectorAll('a')) {
      await navigate(link.hash); expect(document.activeElement.id).toBe(link.hash.slice(1));
    }
    await navigate(host.querySelector('.lp-action').hash);
    expect(host.textContent).toContain('Fictional sandbox');
    expect(financialFetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/analysis', '/api/v1/sandbox']);
    expect(fixture.fetcher).toHaveBeenCalledTimes(1);
  });
  it('offers registration and login from the anonymous local account homepage', async () => {
    window.history.replaceState(null, '', '/');
    const fixture = runtime(); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    expect(host.querySelector('.lp-action').hash).toBe('#register');
    expect(host.querySelector('.lp-secondary').hash).toBe('#login');
    await navigate('register'); expect(host.querySelector('h1').textContent).toBe('Create your account');
    await navigate('login'); expect(host.querySelector('h1').textContent).toBe('Welcome back');
  });
  it.each([{ authenticated: true }, { legacy: true }])('retains direct workspace entry and offers an explicit home route for %o', async (mode) => {
    window.history.replaceState(null, '', '/');
    await render(<Application sessionController={runtime(mode).controller} Workspace={Workspace} />);
    expect(host.querySelector('h1').textContent).toBe('Protected workspace');
    await navigate('home'); expect(host.querySelector('.lp-action').textContent).toBe('Open workspace');
    expect(host.querySelector('a[href="#register"]')).toBeNull();
    await navigate('overview'); expect(host.querySelector('h1').textContent).toBe('Protected workspace');
  });
  it('keeps native dialogs and drafts visible but locks their controls during background verification', async () => {
    const show = vi.fn(function () { this.setAttribute('open', ''); });
    const close = vi.fn(function () { this.removeAttribute('open'); });
    Object.defineProperties(HTMLDialogElement.prototype, { showModal: { configurable: true, value: show }, close: { configurable: true, value: close } });
    const onClose = vi.fn();
    const view = (paused) => <WorkspacePausedContext.Provider value={paused}><Modal title="Fictional invoice" onClose={onClose}><input defaultValue="Fictional draft" /></Modal></WorkspacePausedContext.Provider>;
    await render(view(false)); const input = document.querySelector('input'); expect(document.querySelector('dialog').open).toBe(true);
    await render(view(true)); expect(document.querySelector('dialog').open).toBe(true);
    expect(input.closest('[inert]')).toBeTruthy();
    expect(document.querySelector('dialog [role="status"]').textContent).toContain('Verifying session');
    await act(() => document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })));
    expect(onClose).not.toHaveBeenCalled();
    await render(view(false)); expect(document.querySelector('dialog').open).toBe(true); expect(document.querySelector('input')).toBe(input); expect(input.value).toBe('Fictional draft');
    expect(input.closest('[inert]')).toBeNull(); expect(show).toHaveBeenCalledTimes(1);
    await act(() => root.unmount()); root = createRoot(host); expect(close).toHaveBeenCalledTimes(1);
    delete HTMLDialogElement.prototype.showModal; delete HTMLDialogElement.prototype.close;
  });
  it('labels fields, allows password managers, and toggles password visibility accessibly', async () => {
    await render(<AuthPage controller={{}} />);
    expect(document.activeElement).toBe(document.querySelector('h1'));
    expect(document.querySelector('label[for="email"]')).toBeTruthy();
    expect(document.getElementById('email').autocomplete).toBe('username');
    expect(document.getElementById('password').autocomplete).toBe('current-password');
    const toggle = document.querySelector('[aria-label="Show password"]');
    await act(() => toggle.click());
    expect(document.getElementById('password').type).toBe('text'); expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });
  it('validates inputs locally with linked field errors and focuses the summary', async () => {
    const login = vi.fn(); await render(<AuthPage controller={{ login }} />); await submit();
    expect(login).not.toHaveBeenCalled(); expect(document.getElementById('email').getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('email').getAttribute('aria-describedby')).toBe('email-error');
    expect(document.activeElement.getAttribute('role')).toBe('alert');
  });
  it('checks confirmation before registration and never claims account creation', async () => {
    const register = vi.fn(async () => ({})), onRegistered = vi.fn();
    await render(<AuthPage registration controller={{ register }} onRegistered={onRegistered} />);
    await fill('email', a.email); await fill('password', password); await fill('confirmPassword', 'different'); await submit();
    expect(register).not.toHaveBeenCalled(); expect(document.getElementById('confirmPassword-error').textContent).toContain('match');
    await fill('confirmPassword', password); await submit(); expect(onRegistered).toHaveBeenCalledOnce();
    expect(register).toHaveBeenCalledWith({ email: a.email, password });
  });
  it('disables duplicate submission while waiting and clears passwords on generic failure', async () => {
    let reject; const login = vi.fn(() => new Promise((_, fail) => { reject = fail; }));
    await render(<AuthPage controller={{ login }} />); await fill('email', a.email); await fill('password', password);
    await act(() => document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(document.querySelector('[type="submit"]').disabled).toBe(true);
    await act(async () => reject(Object.assign(new Error('Email or password is incorrect.'), { status: 401 })));
    expect(document.querySelector('[role="alert"]').textContent).toContain('Email or password'); expect(document.getElementById('password').value).toBe('');
  });
});

describe('protected application composition', () => {
  it('keeps a fresh page/refresh gated until identity AND CSRF bootstrap finish', async () => {
    const fixture = runtime({ authenticated: true });
    let release;
    const fetch = fixture.fetcher.getMockImplementation();
    fixture.fetcher.mockImplementation((url, options) => url.endsWith('/auth/csrf')
      ? new Promise((resolve) => { release = resolve; }) : fetch(url, options));
    await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    expect(document.querySelector('h1').textContent).toBe('Checking your session');
    expect(document.querySelector('output')).toBeNull();
    expect(fixture.fetcher.mock.calls.some(([url]) => url.endsWith('/analysis'))).toBe(false);
    await act(async () => release(Response.json({ csrfToken })));
    expect(document.querySelector('output').textContent).toBe(a.email);
  });
  it('does not mount or request a private workspace before /me finishes, including StrictMode', async () => {
    const fixture = runtime({ authenticated: true, pauseIdentity: true });
    // StrictMode's initial aborted probe may consume the pause; a second /me
    // resolves normally and must still precede every financial request.
    await render(<StrictMode><Application sessionController={fixture.controller} Workspace={Workspace} /></StrictMode>);
    expect(document.querySelector('h1').textContent).toBe('Checking your session');
    expect(fixture.fetcher.mock.calls.some(([url]) => url.endsWith('/analysis'))).toBe(false);
    await act(async () => fixture.release());
    expect(document.querySelector('h1').textContent).toBe('Protected workspace');
    const calls = fixture.fetcher.mock.calls.map(([url]) => url);
    expect(calls.indexOf('/api/v1/analysis')).toBeGreaterThan(calls.lastIndexOf('/api/v1/auth/me'));
  });
  it('protects a private deep link and navigates to login without requesting ledger data', async () => {
    window.history.replaceState(null, '', '#invoices'); const fixture = runtime();
    await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    expect(window.location.hash).toBe('#login'); expect(document.querySelector('h1').textContent).toBe('Welcome back');
    expect(fixture.fetcher.mock.calls.some(([url]) => url.endsWith('/analysis'))).toBe(false);
  });
  it('registers separately, displays generic guidance, then logs in through verified API context', async () => {
    const fixture = runtime(); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    await navigate('register'); await fill('email', a.email); await fill('password', password); await fill('confirmPassword', password); await submit();
    expect(window.location.hash).toBe('#login'); expect(document.querySelector('[role="status"]').textContent).toContain('does not confirm');
    expect(document.querySelector('h1').textContent).toBe('Welcome back');
    await fill('email', a.email); await fill('password', password); await submit();
    expect(window.location.hash).toBe('#overview'); expect(document.querySelector('output').textContent).toBe(a.email);
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0);
  });
  it('unmounts all private drafts on logout and restores an empty tree for a different account', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    const input = document.querySelector('input');
    await act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Private previous-owner draft'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => document.querySelector('button').click());
    expect(document.body.textContent).not.toContain('Private previous-owner draft'); expect(document.querySelector('output')).toBeNull();
    fixture.switchUser(); await fill('email', b.email); await fill('password', password); await submit();
    expect(document.querySelector('output').textContent).toBe(b.email); expect(document.querySelector('input').value).toBe('');
  });
  it('rechecks identity on browser focus and clears a changed account workspace', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    fixture.switchUser(); await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('output')).toBeNull(); expect(document.body.textContent).not.toContain(a.email);
    expect(document.querySelector('h1').textContent).toBe('Welcome back');
    expect(window.location.hash).toBe('#login');
  });
  it('locks the cached workspace and clears it when visibility verification reports expiry', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    await act(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    expect(document.querySelector('output').closest('[inert]')).toBeTruthy(); fixture.expire();
    await act(async () => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    expect(document.querySelector('h1').textContent).toBe('Welcome back');
  });
  it('preserves a settled draft after the same session is reverified on focus', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    const input = document.querySelector('input');
    await act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Fictional invoice draft'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('input')).toBe(input); expect(input.value).toBe('Fictional invoice draft');
    expect(input.closest('[hidden]')).toBeNull();
  });
  it('retains the visible workspace, financial state and unsaved form throughout a slow tab return', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    const input = document.querySelector('input'), output = document.querySelector('output');
    await act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Unsaved fictional invoice'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const previous = fixture.controller.getSnapshot();
    let release;
    fixture.fetcher.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const count = fixture.fetcher.mock.calls.length;
    await act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus')); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(document.querySelector('h1').textContent).toBe('Protected workspace');
    expect(document.querySelector('input')).toBe(input); expect(input.value).toBe('Unsaved fictional invoice');
    expect(input.closest('[hidden]')).toBeNull(); expect(input.closest('[inert]')).toBeTruthy();
    expect(document.querySelector('output')).toBe(output); expect(output.textContent).toBe(a.email);
    expect(fixture.fetcher.mock.calls.length - count).toBe(1);
    expect(document.querySelector('[role="status"]').textContent).toContain('Verifying session');
    await expect(previous.api.requestApi('analysis')).rejects.toMatchObject({ name: 'AbortError' });
    await act(async () => release(Response.json({ user: a })));
    expect(fixture.controller.getSnapshot()).toMatchObject({ phase: 'authenticated', epoch: previous.epoch, api: previous.api });
    expect(document.querySelector('input')).toBe(input); expect(input.closest('[inert]')).toBeNull();
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(fixture.fetcher.mock.calls.filter(([url]) => url.endsWith('/analysis'))).toHaveLength(1);
  });
  it.each([401, 403])('clears the workspace on a %s background session rejection', async (status) => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    fixture.fetcher.mockResolvedValueOnce(Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status }));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('output')).toBeNull();
    expect(document.querySelector('h1').textContent).toBe('Welcome back');
  });
  it('clears drafts when the session token rotates even if the user ID is unchanged', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    const previous = fixture.controller.getSnapshot();
    fixture.fetcher.mockResolvedValueOnce(Response.json({ user: a })).mockResolvedValueOnce(Response.json({ csrfToken: 'b'.repeat(64) }));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('output')).toBeNull(); expect(document.querySelector('h1').textContent).toBe('Welcome back');
    await expect(previous.api.requestApi('analysis')).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('immediately discards the previous workspace on a cross-tab account-change event', async () => {
    let channel;
    vi.stubGlobal('BroadcastChannel', class { constructor() { channel = this; } close() {} postMessage() {} });
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    const count = fixture.fetcher.mock.calls.length;
    await act(() => channel.onmessage({ data: { type: 'session-changed' } }));
    expect(document.querySelector('output')).toBeNull(); expect(document.querySelector('h1').textContent).toBe('Welcome back');
    expect(fixture.fetcher).toHaveBeenCalledTimes(count);
  });
  it('fails closed for a network failure during background verification', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    fixture.fetcher.mockRejectedValueOnce(new TypeError('Synthetic offline connection'));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('output')).toBeNull(); expect(fixture.controller.getSnapshot()).toMatchObject({ phase: 'error', user: null, api: null });
  });
  it('does not restore a workspace from a focus check that finishes after cross-tab logout', async () => {
    let channel;
    vi.stubGlobal('BroadcastChannel', class { constructor() { channel = this; } close() {} postMessage() {} });
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    let release;
    fixture.fetcher.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    await act(() => window.dispatchEvent(new Event('focus')));
    const signal = fixture.fetcher.mock.calls.at(-1)[1].signal;
    await act(() => channel.onmessage({ data: { type: 'session-ending' } }));
    expect(signal.aborted).toBe(true); expect(document.querySelector('output')).toBeNull();
    await act(() => channel.onmessage({ data: { type: 'session-ended' } }));
    await act(async () => release(Response.json({ user: a })));
    expect(fixture.controller.getSnapshot()).toMatchObject({ phase: 'anonymous', user: null, api: null });
    expect(document.querySelector('h1').textContent).toBe('Welcome back');
  });
  it('fails closed and discards private state when focus verification hits a storage outage', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    fixture.fetcher.mockResolvedValueOnce(Response.json({ error: { code: 'AUTH_UNAVAILABLE' } }, { status: 503 }));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('output')).toBeNull(); expect(document.querySelector('[role="alert"]').textContent).toContain('temporarily unavailable');
  });
  it('does not replay an interrupted mutation after focus recovery', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    let release; const previousEpoch = fixture.controller.getSnapshot().epoch;
    fixture.fetcher.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const request = fixture.controller.getSnapshot().api.sendApi('invoices', 'POST', 'old-revision', {});
    const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await act(async () => window.dispatchEvent(new Event('focus')));
    release(Response.json({ invoice: 'fictional' }, { headers: { 'X-Workspace-User': a.id } })); await rejected;
    expect(fixture.controller.getSnapshot().epoch).toBeGreaterThan(previousEpoch);
    expect(fixture.fetcher.mock.calls.filter(([url]) => url.endsWith('/invoices'))).toHaveLength(1);
  });
  it('revalidates bfcache restoration and rejects an expired session', async () => {
    const fixture = runtime({ authenticated: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />); fixture.expire();
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(document.querySelector('h1').textContent).toBe('Welcome back'); expect(document.querySelector('output')).toBeNull();
  });
  it('handles hash back/forward without permitting an anonymous protected route', async () => {
    const fixture = runtime(); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    await navigate('register'); expect(document.querySelector('h1').textContent).toBe('Create your account');
    await navigate('login'); expect(document.querySelector('h1').textContent).toBe('Welcome back');
    await navigate('settings'); expect(window.location.hash).toBe('#login'); expect(document.querySelector('output')).toBeNull();
  });
  it('preserves legacy rendering and makes no auth request in a non-account capability', async () => {
    const fixture = runtime({ legacy: true }); await render(<Application sessionController={fixture.controller} Workspace={Workspace} />);
    expect(document.body.textContent).toContain('Legacy workspace'); expect(fixture.fetcher).toHaveBeenCalledTimes(1);
  });
});
