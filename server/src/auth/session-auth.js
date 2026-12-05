import express from 'express';
import session from 'express-session';
import { csrfSync } from 'csrf-sync';
import { z } from 'zod';
import { isLoopbackHost } from '../config/env.js';
import { LedgerError } from '../ledger/errors.js';
import { authVersionSchema, emailSchema, passwordSchema, toUserDTO, userIdSchema } from './identity.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { ABSOLUTE_MS, IDLE_MS, PREAUTH_MS, authRequired, authUnavailable, createPasswordGate, guardedSessionStore } from './security.js';

const credentialsSchema = z.strictObject({ email: emailSchema, password: passwordSchema });
const sessionAuthSchema = z.strictObject({
  userId: userIdSchema, authVersion: authVersionSchema,
  authenticatedAt: z.number().int().nonnegative(), lastSeenAt: z.number().int().nonnegative(),
});

export function sessionCookieOptions(origin) {
  return { httpOnly: true, secure: new URL(origin).protocol === 'https:', sameSite: 'lax', path: '/', maxAge: PREAUTH_MS };
}

// All injected dependencies are server-owned; there are no caller-supplied owner IDs.
export function createSessionAuth({ origin, secret, store, users, revocations, limiter, provisionOwner,
  now = Date.now, hash = hashPassword, verify = verifyPassword, passwordGate = createPasswordGate(),
}) {
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.origin !== origin || !isLoopbackHost(parsedOrigin.hostname)
    || !['http:', 'https:'].includes(parsedOrigin.protocol) || typeof secret !== 'string'
    || secret.length < 43 || secret.length > 256 || /\s/.test(secret)
    || !store || !users || !revocations || !limiter || typeof provisionOwner !== 'function') {
    throw new Error('A complete local account runtime is required.');
  }
  const router = express.Router();
  const security = express.Router();
  const cookie = sessionCookieOptions(origin);
  const cookieName = cookie.secure ? '__Host-cashrescue.sid' : 'cashrescue.sid.dev';
  const { generateToken, csrfSynchronisedProtection } = csrfSync({ size: 32 });
  const persist = (req) => new Promise((resolve, reject) => req.session.save((error) => error ? reject(authUnavailable()) : resolve()));
  const regenerate = (req) => new Promise((resolve, reject) => req.session.regenerate((error) => error ? reject(authUnavailable()) : resolve()));
  function clearCookie(res) { res.clearCookie(cookieName, { httpOnly: true, secure: cookie.secure, sameSite: 'lax', path: '/' }); }
  async function invalidate(req, res) {
    // Tombstones outlive old authenticated sessions, so concurrent stale saves
    // cannot restore authentication after logout or revocation.
    try {
      await revocations.revoke(req.sessionID, now() + ABSOLUTE_MS);
      await new Promise((resolve, reject) => req.session.destroy((error) => error ? reject(authUnavailable()) : resolve()));
    } finally { clearCookie(res); }
  }
  security.use((req, _res, next) => {
    if (cookie.secure && !req.secure) return next(new LedgerError(403, 'AUTH_HTTPS', 'Use the HTTPS account origin.'));
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)
      && (req.get('Origin') !== origin || req.get('Sec-Fetch-Site') === 'cross-site')) {
      return next(new LedgerError(403, 'AUTH_ORIGIN', 'Open the account workspace directly.'));
    }
    next();
  });
  security.use(async (req, res, next) => {
    try { await limiter.edge(req.ip); next(); }
    catch (error) { if (error.retryAfter) res.set('Retry-After', String(error.retryAfter)); next(error); }
  });
  security.use(session({
    name: cookieName, secret, store: guardedSessionStore(store, revocations),
    resave: false, saveUninitialized: false, rolling: true, cookie,
  }));
  security.use(async (req, res, next) => {
    try {
      if (!req.session) throw authUnavailable();
      if (await revocations.isRevoked(req.sessionID)) {
        await invalidate(req, res); throw authRequired();
      }
      const time = now();
      if (req.session.auth) {
        const result = sessionAuthSchema.safeParse(req.session.auth);
        if (!result.success || result.data.authenticatedAt > time || result.data.lastSeenAt > time
          || time - result.data.authenticatedAt >= ABSOLUTE_MS || time - result.data.lastSeenAt >= IDLE_MS) {
          await invalidate(req, res); throw authRequired();
        }
        const identity = await users.findIdentityById(result.data.userId);
        if (!identity || identity.status !== 'active' || identity.authVersion !== result.data.authVersion) {
          await invalidate(req, res); throw authRequired();
        }
        req.user = Object.freeze({ ...toUserDTO(identity), authVersion: identity.authVersion });
        req.session.auth.lastSeenAt = time;
        req.session.cookie.maxAge = Math.min(IDLE_MS, result.data.authenticatedAt + ABSOLUTE_MS - time);
      } else {
        if (req.path === '/csrf') req.session.startedAt ??= time;
        if (req.session.startedAt !== undefined && (!Number.isSafeInteger(req.session.startedAt) || req.session.startedAt > time
          || time - req.session.startedAt >= PREAUTH_MS)) {
          await invalidate(req, res); throw authRequired();
        }
        if (req.session.startedAt !== undefined) req.session.cookie.maxAge = req.session.startedAt + PREAUTH_MS - time;
      }
      next();
    } catch (error) { next(error instanceof LedgerError ? error : authUnavailable()); }
  });
  router.use(security, csrfSynchronisedProtection);
  const json = express.json({ limit: '8kb', inflate: false });

  router.get('/csrf', async (req, res) => {
    const csrfToken = generateToken(req);
    await persist(req);
    res.json({ csrfToken });
  });
  router.post('/register', json, async (req, res) => {
    const { email, password } = credentialsSchema.parse(req.body);
    try {
      await limiter.credentials(req.ip, email);
      const passwordHash = await passwordGate(() => hash(password));
      try { await users.create({ email, passwordHash }); }
      catch (error) { if (error.code !== 'DUPLICATE_EMAIL') throw error; }
      await persist(req);
      res.json({ message: 'Continue to sign in.' });
    } catch (error) {
      if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
      throw error instanceof LedgerError ? error : authUnavailable();
    }
  });
  router.post('/login', json, async (req, res) => {
    const { email, password } = credentialsSchema.parse(req.body);
    try {
      await limiter.credentials(req.ip, email);
      const record = await users.findCredentialsByEmail(email);
      const matches = await passwordGate(() => verify(password, record?.passwordHash));
      if (!matches || !record || record.status !== 'active') {
        await persist(req);
        throw new LedgerError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      }
      const user = toUserDTO(record);
      const version = authVersionSchema.parse(record.authVersion);
      await provisionOwner(user.id);
      await revocations.revoke(req.sessionID, now() + ABSOLUTE_MS);
      await regenerate(req);
      req.session.auth = { userId: user.id, authVersion: version, authenticatedAt: now(), lastSeenAt: now() };
      req.session.cookie.maxAge = IDLE_MS;
      const csrfToken = generateToken(req, true);
      await persist(req);
      res.json({ user, csrfToken });
    } catch (error) {
      if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
      throw error instanceof LedgerError ? error : authUnavailable();
    }
  });
  router.post('/logout', json, async (req, res) => {
    await invalidate(req, res);
    res.status(204).end();
  });
  router.get('/me', async (req, res) => {
    if (!req.user) throw authRequired();
    await persist(req);
    res.json({ user: toUserDTO(req.user) });
  });
  function safeAuthError(error, _req, _res, next) {
    if (error.code === 'EBADCSRFTOKEN') return next(new LedgerError(403, 'CSRF_INVALID', 'Refresh the sign-in form and try again.'));
    next(error instanceof LedgerError || error instanceof z.ZodError || error.type ? error : authUnavailable());
  }
  router.use(safeAuthError);
  const protect = express.Router();
  protect.use(security);
  protect.use((req, _res, next) => next(req.user ? undefined : authRequired()));
  protect.use(csrfSynchronisedProtection);
  protect.use(async (req, _res, next) => {
    // A failed refresh/save must deny access before any ledger write, multipart
    // parsing, calculation, or external provider call is allowed to begin.
    try { await persist(req); next(); } catch (error) { next(error); }
  });
  protect.use(safeAuthError);
  return Object.freeze({ ready: true, router, protect, origin });
}
