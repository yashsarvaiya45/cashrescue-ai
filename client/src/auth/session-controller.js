import { createWorkspaceApi, legacyApi, readApiResponse } from '../api.js';
import { sessionUserSchema } from './validation.js';

const cancelled = () => new DOMException('This session request is no longer current.', 'AbortError');
const validUser = (user) => sessionUserSchema.safeParse(user).success;
export function authErrorMessage(error) {
  if (error.status === 429) return 'Too many attempts. ' + (error.retryAfter ? `Try again in ${error.retryAfter} seconds.` : 'Wait a moment before trying again.');
  if (error.status === 503 || error.status === 502 || error.status === 504) return 'The service is temporarily unavailable. Please try again shortly.';
  if (error.code === 'CSRF_INVALID') return 'Your form expired. Refresh the sign-in form and submit again.';
  if (error.status === 403) return 'This request was not allowed. Open the local workspace directly and try again.';
  return error.message || 'The request could not be completed. Please try again.';
}

// One controller per mounted application/tab. No user, password, cookie, token
// or workspace data is persisted to Web Storage. Each workspace captures its
// own permanently revocable transport, not a mutable global API singleton.
export function createSessionController({ fetcher = (...args) => fetch(...args) } = {}) {
  let state = Object.freeze({ phase: 'checking', user: null, api: null, epoch: 0, notice: '', error: '' });
  let epoch = 0, control = new AbortController(), scope = null, csrfToken = null, accountMode = null;
  let channel, connected = false, disposed = false;
  const listeners = new Set();
  function publish(values) { state = Object.freeze({ ...state, ...values }); for (const listener of listeners) listener(); }
  function check(version, signal = control.signal) { if (disposed || epoch !== version || signal.aborted) throw cancelled(); }
  function reset(phase, notice = '') {
    epoch += 1; control.abort(); control = new AbortController();
    if (scope) { scope.active = false; scope.controller.abort(); }
    scope = null; csrfToken = null;
    publish({ phase, user: null, api: null, epoch, notice, error: '' });
    return epoch;
  }
  async function authRequest(path, options = {}, version = epoch) {
    const signal = control.signal; check(version, signal);
    const response = await fetcher('/api/v1/' + path, { ...options, signal, credentials: 'same-origin', cache: 'no-store' });
    check(version, signal);
    try { const value = await readApiResponse(response); check(version, signal); return value; }
    catch (error) { check(version, signal); throw error; }
  }
  async function token(version, retry = true) {
    let result;
    try { result = await authRequest('auth/csrf', {}, version); }
    catch (error) {
      if (retry && error.status === 401) result = await authRequest('auth/csrf', {}, version);
      else throw error;
    }
    if (typeof result?.csrfToken !== 'string' || !/^[a-f0-9]{64}$/i.test(result.csrfToken)) throw new Error('The sign-in form could not be secured.');
    check(version); csrfToken = result.csrfToken; return csrfToken;
  }
  const broadcast = (type = 'session-changed') => {
    try { channel?.postMessage({ type }); } catch { /* Focus verification remains available when messaging is blocked. */ }
  };
  function anonymous(notice = '') { reset('anonymous', notice); }
  function pause() {
    if (!scope || !['authenticated', 'suspended'].includes(state.phase)) return;
    if (scope.pending) scope.interruptedRequest = true;
    scope.active = false; scope.controller.abort(); publish({ phase: 'suspended' });
  }
  async function recheck() {
    if (!scope || !['authenticated', 'suspended'].includes(state.phase)) return;
    const captured = scope, version = epoch;
    pause(); publish({ phase: 'rechecking' });
    try {
      const user = (await authRequest('auth/me', {}, version)).user;
      if (!validUser(user) || user.id !== captured.user.id) {
        anonymous('Your session changed. Sign in again to continue.'); return;
      }
      const freshToken = await token(version, false); check(version);
      // A rotated token may mean a different session, even for the same user.
      // Only the unchanged, verified session may resume existing drafts.
      if (freshToken !== captured.token) {
        anonymous('Your session changed. Sign in again to continue.'); return;
      }
      if (captured.interruptedRequest) {
        await bootstrap('Your session was refreshed. Review your workspace before continuing.'); return;
      }
      if (globalThis.document?.visibilityState === 'hidden') { publish({ phase: 'suspended' }); return; }
      captured.controller = new AbortController(); captured.active = true;
      publish({ phase: 'authenticated', error: '' });
    } catch (error) {
      if (error.name === 'AbortError' || epoch !== version || disposed) return;
      if ([401, 403].includes(error.status)) { anonymous('Your session expired or could not be verified. Sign in again to continue.'); broadcast('session-ended'); return; }
      reset('error'); publish({ error: authErrorMessage(error) });
    }
  }
  function activate(user, version, notice = state.notice) {
    check(version);
    if (!validUser(user) || !csrfToken) throw new Error('The session could not be verified.');
    const identity = Object.freeze(sessionUserSchema.parse(user));
    const captured = { user: identity, token: csrfToken, controller: new AbortController(), active: true, version, pending: 0, interruptedRequest: false };
    scope = captured;
    function assertCurrent() {
      if (!captured.active || captured.controller.signal.aborted || scope !== captured || epoch !== version) throw cancelled();
    }
    async function request(path, options = {}) {
      assertCurrent();
      const controller = new AbortController();
      const scopeSignal = captured.controller.signal;
      const mutation = !['GET', 'HEAD', 'OPTIONS'].includes((options.method ?? 'GET').toUpperCase());
      captured.pending += 1;
      const abort = () => controller.abort();
      for (const signal of [scopeSignal, options.signal].filter(Boolean)) {
        if (signal.aborted) controller.abort(); else signal.addEventListener('abort', abort, { once: true });
      }
      const headers = new Headers(options.headers);
      headers.set('X-Workspace-User', captured.user.id);
      if (mutation) headers.set('X-CSRF-Token', captured.token);
      try {
        controller.signal.throwIfAborted();
        const response = await fetcher('/api/v1/' + path, { ...options, headers, signal: controller.signal,
          credentials: 'same-origin', cache: 'no-store' });
        assertCurrent(); controller.signal.throwIfAborted();
        if (response.ok && !response.headers.get('X-Workspace-User')) {
          reset('error'); publish({ error: 'The workspace identity could not be verified. Please retry.' }); throw cancelled();
        }
        if (response.ok && response.headers.get('X-Workspace-User') !== captured.user.id) {
          anonymous('Your session changed. Sign in again to continue.'); throw cancelled();
        }
        let data;
        try { data = await readApiResponse(response); }
        catch (error) {
          assertCurrent(); controller.signal.throwIfAborted();
          if (error.status === 401) { anonymous('Your session expired. Sign in again to continue.'); broadcast('session-ended'); throw cancelled(); }
          if (error.code === 'WORKSPACE_CHANGED') {
            anonymous('Your session changed. Sign in again to continue.'); throw cancelled();
          }
          if (error.code === 'CSRF_INVALID') {
            void bootstrap('Your session was refreshed. Review your workspace before submitting again.');
            throw cancelled();
          }
          if ([429, 502, 503, 504].includes(error.status)) error.message = authErrorMessage(error);
          throw error;
        }
        assertCurrent(); controller.signal.throwIfAborted(); return data;
      } finally {
        captured.pending -= 1;
        scopeSignal.removeEventListener('abort', abort);
        options.signal?.removeEventListener('abort', abort);
      }
    }
    publish({ phase: 'authenticated', user: identity, api: createWorkspaceApi(request), epoch: version, notice, error: '' });
  }
  async function bootstrap(notice = '') {
    const version = reset('checking', notice);
    try {
      if (accountMode === null) {
        const capabilities = await authRequest('capabilities', {}, version);
        if (typeof capabilities?.accountMode !== 'boolean') throw new Error('The server mode could not be verified.');
        accountMode = capabilities.accountMode;
        publish({ publicDemo: capabilities.publicDemo === true });
      }
      if (!accountMode) { check(version); publish({ phase: 'legacy', api: legacyApi }); return; }
      let user;
      try { user = (await authRequest('auth/me', {}, version)).user; }
      catch (error) {
        if (error.status !== 401) throw error;
        check(version); publish({ phase: 'anonymous', notice }); return;
      }
      await token(version, false);
      activate(user, version);
    } catch (error) {
      if (error.name === 'AbortError' || epoch !== version || disposed) return;
      if (error.status === 401) { anonymous('Your session expired. Sign in again to continue.'); return; }
      check(version); publish({ phase: 'error', error: authErrorMessage(error) });
    }
  }
  async function submit(kind, credentials) {
    if (accountMode !== true || state.phase !== 'anonymous') throw new Error('The sign-in form is not ready.');
    const version = epoch;
    try {
      await token(version);
      const result = await authRequest('auth/' + kind, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(credentials) }, version);
      if (kind === 'register') return { message: 'Continue to sign in.' };
      if (!validUser(result?.user) || !/^[a-f0-9]{64}$/i.test(result.csrfToken ?? '')) throw new Error('The session could not be verified.');
      csrfToken = result.csrfToken;
      const verified = (await authRequest('auth/me', {}, version)).user;
      if (verified?.id !== result.user.id) throw new Error('Your session changed in another tab. Sign in again.');
      activate(verified, version, ''); broadcast(); return result;
    } catch (error) {
      if (error.name !== 'AbortError' && epoch === version && (error.code === 'CSRF_INVALID' || error.status === 401)) csrfToken = null;
      throw error;
    }
  }
  async function logout() {
    const version = reset('signing-out');
    // Clear all visible data immediately, even if the server cannot revoke the
    // session. A failed logout is shown explicitly and can be retried safely.
    broadcast('session-ending');
    try {
      await token(version);
      await authRequest('auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrfToken } }, version);
      anonymous('You have signed out.'); broadcast('session-ended');
    } catch (error) {
      if (error.name === 'AbortError' || epoch !== version || disposed) return;
      check(version);
      if (error.status === 401) { anonymous('You have signed out.'); broadcast('session-ended'); return; }
      publish({ phase: 'logout-error', error: 'Your workspace is hidden, but server sign-out could not be confirmed. ' + authErrorMessage(error) });
    }
  }
  function cancelForm() { if (state.phase === 'anonymous') reset('anonymous', state.notice); }
  function connect() {
    if (connected) return () => {};
    connected = true; disposed = false;
    if (typeof BroadcastChannel !== 'undefined') {
      try { channel = new BroadcastChannel('cashrescue-session'); } catch { channel = null; }
      if (channel) channel.onmessage = (event) => {
        if (accountMode !== true) return;
        if (event.data?.type === 'session-changed') anonymous('Your session changed in another tab. Sign in again to continue.');
        if (event.data?.type === 'session-ending') reset('remote-signout');
        if (event.data?.type === 'session-ended') anonymous('Your session ended in another tab. Sign in again to continue.');
      };
    }
    const focused = () => { if (accountMode === true) void recheck(); };
    const hidden = () => {
      if (document.visibilityState === 'hidden' && accountMode === true) pause();
      if (document.visibilityState === 'visible' && state.phase === 'suspended') void recheck();
    };
    const restored = (event) => { if (event.persisted && accountMode === true) { if (scope) void recheck(); else void bootstrap(); } };
    globalThis.addEventListener?.('focus', focused);
    globalThis.addEventListener?.('pageshow', restored);
    globalThis.document?.addEventListener('visibilitychange', hidden);
    return () => {
      connected = false; channel?.close(); channel = null;
      globalThis.removeEventListener?.('focus', focused); globalThis.removeEventListener?.('pageshow', restored);
      globalThis.document?.removeEventListener('visibilitychange', hidden);
      reset('checking'); disposed = true;
    };
  }
  return Object.freeze({ getSnapshot: () => state, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    bootstrap, login: (values) => submit('login', values), register: (values) => submit('register', values), logout, cancelForm, connect });
}
