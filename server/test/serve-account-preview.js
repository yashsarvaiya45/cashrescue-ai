// Local UI verification ONLY. No dotenv import, Mongo client, disk persistence,
// live provider, or production runtime startup. All data disappears on exit.
import { randomUUID } from 'node:crypto';
import session from 'express-session';
import { createApp } from '../src/app.js';
import { createSessionAuth } from '../src/auth/session-auth.js';
import { createAccountLedgerService } from '../src/ledger/account-service.js';
import { createMemoryRepository } from '../src/ledger/repository.js';
import { normalizeEmail, toUserDTO } from '../src/auth/identity.js';
import { LedgerError } from '../src/ledger/errors.js';

const mode = process.argv[2] ?? 'account';
if (!['account', 'demo', 'public-demo'].includes(mode)) throw new Error('Choose account, demo, or public-demo.');
const port = Number(process.argv[3] ?? 3005), origin = `http://127.0.0.1:${port}`;
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a non-privileged local port.');
const records = new Map(), ledgers = new Map(), revoked = new Map(), counters = new Map();
const users = {
  async create({ email, passwordHash }) {
    email = normalizeEmail(email);
    if ([...records.values()].some((record) => record.email === email)) throw Object.assign(new Error('Duplicate synthetic email'), { code: 'DUPLICATE_EMAIL' });
    const timestamp = new Date().toISOString(), record = { _id: randomUUID(), email, passwordHash, status: 'active', authVersion: 0, createdAt: timestamp, updatedAt: timestamp };
    records.set(record._id, record); return toUserDTO(record);
  },
  async findCredentialsByEmail(email) { return [...records.values()].find((record) => record.email === normalizeEmail(email)) ?? null; },
  async findIdentityById(id) { const record = records.get(id); return record ? { ...toUserDTO(record), authVersion: record.authVersion } : null; },
};
function consume(key, max, duration) {
  const now = Date.now(), previous = counters.get(key), bucket = previous?.until > now ? previous : { count: 0, until: now + duration };
  bucket.count += 1; counters.set(key, bucket);
  if (bucket.count > max) throw Object.assign(new LedgerError(429, 'AUTH_RATE_LIMIT', 'Too many synthetic attempts. Wait before retrying.'), { retryAfter: Math.ceil((bucket.until - now) / 1000) });
}
const runtime = createSessionAuth({ origin, secret: randomUUID() + randomUUID(), store: new session.MemoryStore(), users,
  revocations: { async revoke(id, until) { revoked.set(id, until); }, async isRevoked(id) { return (revoked.get(id) ?? 0) > Date.now(); } },
  limiter: { async edge(ip) { consume('ip:' + ip, 120, 60_000); }, async credentials(ip, email) { consume('login:' + ip, 30, 900_000); consume('account:' + email, 10, 900_000); } },
  async provisionOwner(id) {
    if (!ledgers.has(id)) ledgers.set(id, createMemoryRepository({ revision: randomUUID(), business: {
      id: randomUUID(), name: 'My business', currency: 'INR', openingBalancePaise: 0,
      forecastStartDate: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(),
    }, invoices: [], expenses: [] }));
  },
});
const accountRuntime = { ...runtime, createLedgerServiceForUser(id) {
  if (!ledgers.has(id)) throw new Error('Synthetic workspace unavailable.');
  return createAccountLedgerService(ledgers.get(id));
} };
const server = createApp({ mode, ...(mode === 'account' && { accountRuntime }) }).listen(port, '127.0.0.1', () => {
  console.log(`Synthetic ${mode} UI preview: ${origin}. Memory only; no Atlas or live AI. Use fictional credentials. Stop with Ctrl+C.`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
