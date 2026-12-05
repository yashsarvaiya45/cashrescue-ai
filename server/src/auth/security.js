import { createHmac } from 'node:crypto';
import session from 'express-session';
import { RateLimiterMongo } from 'rate-limiter-flexible';
import { LedgerError } from '../ledger/errors.js';

export const PREAUTH_MS = 5 * 60_000;
export const IDLE_MS = 30 * 60_000;
export const ABSOLUTE_MS = 8 * 60 * 60_000;
export const authUnavailable = () => new LedgerError(503, 'AUTH_UNAVAILABLE', 'Authentication is temporarily unavailable.');
export const authRequired = () => new LedgerError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
export const digestKey = (secret, value) => createHmac('sha256', secret).update(value).digest('hex');

// No touch/clear forwarding: routes explicitly await saves before responding.
// Native store errors must never reach Express with connection/session details.
export function guardedSessionStore(raw, revocations) {
  class GuardedStore extends session.Store {
    get(sid, callback) {
      try { raw.get(sid, (error, value) => callback(error ? authUnavailable() : null, value)); }
      catch { callback(authUnavailable()); }
    }
    set(sid, value, callback) {
      Promise.resolve().then(() => revocations.isRevoked(sid)).then((revoked) => {
        if (revoked) return callback(authRequired());
        raw.set(sid, value, (error) => callback(error ? authUnavailable() : null));
      }).catch(() => callback(authUnavailable()));
    }
    destroy(sid, callback) {
      try { raw.destroy(sid, (error) => callback(error ? authUnavailable() : null)); }
      catch { callback(authUnavailable()); }
    }
  }
  return new GuardedStore();
}

export function createPasswordGate(maximum = 2) {
  let active = 0;
  return async (operation) => {
    if (active >= maximum) throw new LedgerError(429, 'AUTH_BUSY', 'Authentication is busy. Try again shortly.');
    active += 1;
    try { return await operation(); } finally { active -= 1; }
  };
}

export function createPersistentAuthLimiter({ client, database, secret, collectionName = 'auth_rate_limits' }) {
  if (typeof collectionName !== 'string' || (collectionName !== 'auth_rate_limits'
    && !/^cashrescue_test_r4c_[a-f0-9]{32}_rate_limits$/.test(collectionName))) throw authUnavailable();
  const options = {
    storeClient: client, dbName: database, tableName: collectionName,
    disableIndexesCreation: true, duration: 15 * 60,
  };
  const edge = new RateLimiterMongo({ ...options, keyPrefix: 'auth_edge', points: 120, duration: 60 });
  const ip = new RateLimiterMongo({ ...options, keyPrefix: 'auth_ip', points: 30 });
  const account = new RateLimiterMongo({ ...options, keyPrefix: 'auth_account', points: 10 });
  async function consume(limiter, key) {
    try { await limiter.consume(digestKey(secret, key)); }
    catch (error) {
      if (!(error instanceof Error) && Number.isFinite(error?.msBeforeNext)) {
        const failure = new LedgerError(429, 'AUTH_RATE_LIMIT', 'Too many authentication attempts. Try again later.');
        failure.retryAfter = Math.max(1, Math.ceil(error.msBeforeNext / 1000));
        throw failure;
      }
      throw authUnavailable();
    }
  }
  return {
    async edge(address) { await consume(edge, address); },
    async credentials(address, email) {
      await consume(ip, address);
      await consume(account, email);
    },
  };
}
