import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { readEnv } from '../../src/config/env.js';
import { createAccountRuntime } from '../../src/auth/runtime.js';
import { prepareAuthStorage } from '../../src/auth/storage-bindings.js';
import { createPersistentAuthLimiter, digestKey } from '../../src/auth/security.js';
import { passwordHashSchema, userIdSchema } from '../../src/auth/identity.js';
import { getUserModel } from '../../src/auth/user-model.js';
import { getOwnerLedgerModel } from '../../src/ledger/owner-repository.js';
import { allowedAuthCommand, authTestNames, createAuthCollectionOwnership } from './auth-atlas-safety.js';

export function createAuthAtlasHarness({ port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid isolated test port.');
  const token = randomUUID().replaceAll('-', ''), names = authTestNames(token);
  const secret = randomBytes(32).toString('base64url'), marker = randomBytes(32).toString('hex');
  const password = `R4C3 fictional password phrase ${token}`;
  const origin = port ? `http://127.0.0.1:${port}` : 'http://127.0.0.1:5174';
  const clients = [], servers = new Set(), emails = new Set();
  let uri, settings, connection, bindings, storage, runtime, base, ownership, template, userSchema, ownerSchema;
  let violations = 0, commands = 0, closedClients = 0;
  const observed = new Set();
  function assertAudit() { if (violations) throw new Error('Namespace audit violation; further operations refused.'); }
  function assertBindings() { if (!storage) throw new Error('Storage preflight missing.'); storage.assertBindings(); }
  function email(label) {
    if (!/^[a-z0-9-]{1,30}$/.test(label)) throw new Error('Use a fictional test account label.');
    const result = `${label}.${token}@example.test`; emails.add(result); return result;
  }
  function native(role) {
    assertAudit(); assertBindings();
    if (!Object.hasOwn(names, role)) throw new Error('Unknown test collection.');
    return role === 'userModel' || role === 'ownerLedgerModel' ? bindings[role].collection.collection : bindings[role];
  }
  async function verifyPermissions() {
    const client = connection.getClient();
    if (connection.name !== 'cashrescue_ai' || client.options.credentials?.username !== 'cashrescue_app'
      || client.options.tls !== true || client.options.rejectUnauthorized === false || client.options.checkServerIdentity !== undefined) {
      throw new Error('Unsafe connected account configuration.');
    }
    await connection.db.command({ ping: 1 }, { maxTimeMS: 3_000 });
    const status = await connection.db.command({ connectionStatus: 1, showPrivileges: true }, { maxTimeMS: 3_000 });
    const auth = status.authInfo ?? status.authinfo, roles = auth?.authenticatedUserRoles, users = auth?.authenticatedUsers;
    const privileges = auth?.authenticatedUserPrivileges;
    if (users?.length !== 1 || users[0].user !== 'cashrescue_app' || roles?.length !== 1
      || roles[0].role !== 'readWrite' || roles[0].db !== 'cashrescue_ai' || !Array.isArray(privileges)
      || privileges.some(({ resource }) => resource?.cluster === true || resource?.anyResource === true
        || (Object.hasOwn(resource ?? {}, 'db') && resource.db !== 'cashrescue_ai'))) throw new Error('Application account permission check failed.');
  }
  async function connect() {
    connection = mongoose.createConnection(); clients.push(connection);
    connection.on('error', () => {});
    await connection.openUri(uri, { serverSelectionTimeoutMS: 5_000, connectTimeoutMS: 5_000, socketTimeoutMS: 10_000,
      maxPoolSize: 4, minPoolSize: 0, autoIndex: false, autoCreate: false, bufferCommands: false,
      tls: true, tlsAllowInvalidCertificates: false, tlsAllowInvalidHostnames: false,
      monitorCommands: true, mongodbLogComponentSeverities: { default: 'off' }, appName: 'cashrescue-r4c-isolated-auth-tests' });
    connection.getClient().on('commandStarted', (event) => {
      commands += 1;
      if (!allowedAuthCommand(event, names)) violations += 1;
      const target = event.commandName === 'listCollections' ? event.command.filter?.name : event.command[event.commandName];
      if (Object.values(names).includes(target)) observed.add(target);
    });
    await verifyPermissions();
    // Never compile default models on a live connection. Only schema templates
    // obtained from a disconnected connection and unique test model names.
    bindings = {
      userModel: connection.model('R4C3User_' + token, userSchema.clone(), names.userModel),
      ownerLedgerModel: connection.model('R4C3Ledger_' + token, ownerSchema.clone(), names.ownerLedgerModel),
      sessions: connection.db.collection(names.sessions), revocations: connection.db.collection(names.revocations),
      rateLimits: connection.db.collection(names.rateLimits),
    };
    storage = prepareAuthStorage({ connection, bindings });
    if (Object.entries(names).some(([role, name]) => storage.names[role] !== name)) throw new Error('Incomplete storage plan.');
  }
  async function stopServers() {
    await Promise.all([...servers].map((server) => new Promise((resolve, reject) => {
      if (!server.listening) return resolve();
      server.close((error) => error ? reject(error) : resolve());
      // Browser pools may retain preconnected sockets that have not sent HTTP
      // headers. Bound shutdown to this test server's sockets before restart.
      server.closeAllConnections();
    })));
    servers.clear();
  }
  async function startApp(mode = 'account') {
    const app = createApp({ mode, accountRuntime: runtime });
    const server = app.listen(mode === 'account' ? port : 0, '127.0.0.1'); servers.add(server); await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  async function initializeRuntime() {
    await ownership.verifyAll(); assertAudit(); assertBindings();
    runtime = await createAccountRuntime({ connection, settings, bindings });
    base = await startApp();
  }
  function browser(initialCookie = '') {
    let cookie = initialCookie, csrfToken;
    return {
      get cookie() { return cookie; },
      get token() { return csrfToken; },
      async request(path, { method = 'GET', body, csrf = true } = {}) {
        const response = await fetch(base + '/api/v1/' + path, { method, signal: AbortSignal.timeout(20_000),
          headers: { Origin: origin, ...(cookie && { Cookie: cookie }), ...(csrf && csrfToken && { 'X-CSRF-Token': csrfToken }),
            ...(body !== undefined && { 'Content-Type': 'application/json' }) },
          ...(body !== undefined && { body: JSON.stringify(body) }) });
        const setCookies = response.headers.getSetCookie();
        if (setCookies.length) cookie = setCookies.at(-1).split(';')[0];
        const data = response.status === 204 ? null : await response.json();
        if (data?.csrfToken) csrfToken = data.csrfToken;
        return { status: response.status, data, cookies: setCookies, headers: response.headers };
      },
      csrf() { return this.request('auth/csrf'); },
      register(label = 'primary') { return this.request('auth/register', { method: 'POST', body: { email: email(label), password } }); },
      login(label = 'primary') { return this.request('auth/login', { method: 'POST', body: { email: email(label), password } }); },
    };
  }
  function sessionKey(cookie) {
    const value = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
    const sid = value.startsWith('s:') ? value.slice(2, value.lastIndexOf('.')) : '';
    if (!/^[A-Za-z0-9_-]{32}$/.test(sid)) throw new Error('Invalid synthetic session cookie.');
    return digestKey(secret, sid);
  }
  async function user(label = 'primary') { return native('userModel').findOne({ email: email(label) }); }
  async function verifyAll() { assertAudit(); assertBindings(); await ownership.verifyAll(); }
  function validRecords(rows) {
    const users = rows.get('userModel') ?? [], ids = new Set(users.map(({ _id }) => _id));
    if (users.some((record) => !userIdSchema.safeParse(record._id).success || !emails.has(record.email)
      || !passwordHashSchema.safeParse(record.passwordHash).success || Object.hasOwn(record, 'password'))) return false;
    if ((rows.get('ownerLedgerModel') ?? []).some((record) => !ids.has(record.ownerId)
      || record._id !== record.snapshot?.business?.id || !userIdSchema.safeParse(record._id).success)) return false;
    for (const record of rows.get('sessions') ?? []) {
      if (!/^[a-f0-9]{64}$/.test(record._id) || !(record.expires instanceof Date)) return false;
      try { const data = JSON.parse(record.session); if (data.auth && !ids.has(data.auth.userId)) return false; }
      catch { return false; }
    }
    if ((rows.get('revocations') ?? []).some((record) => !/^[a-f0-9]{64}$/.test(record._id) || !(record.expiresAt instanceof Date))) return false;
    if ((rows.get('rateLimits') ?? []).some((record) => !/^auth_(edge|ip|account):[a-f0-9]{64}$/.test(record.key)
      || !Number.isSafeInteger(record.points) || record.points < 0 || !(record.expire instanceof Date))) return false;
    return true;
  }
  return {
    token, names, email, browser, native, sessionKey, user, verifyAll,
    get bindings() { return bindings; }, get runtime() { return runtime; },
    get base() { return base; },
    get commandCount() { return commands; },
    get password() { return password; }, // Synthetic only. Never include in logs/assertion messages.
    limiter() { return createPersistentAuthLimiter({ client: storage.rateLimitClient, database: 'cashrescue_ai', secret,
      collectionName: names.rateLimits }); },
    accountLimitKey(label) { return 'auth_account:' + digestKey(secret, email(label)); },
    async open() {
      if (process.env.CASHRESCUE_RUN_MONGO_AUTH_TESTS !== '1' || process.env.DEBUG || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
        throw new Error('Explicit safe live-test opt-in required.');
      }
      const local = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8'));
      if (process.env.MONGODB_URI && process.env.MONGODB_URI !== local.MONGODB_URI) throw new Error('Inherited database URI mismatch.');
      uri = local.MONGODB_URI;
      settings = readEnv({ MONGODB_URI: uri, ACCOUNT_MODE: 'true', PUBLIC_DEMO: 'false', HOST: '127.0.0.1',
        ACCOUNT_ORIGIN: origin, SESSION_SECRET: secret, NODE_ENV: 'test' });
      const options = new mongoose.mongo.MongoClient(uri).options;
      const atlasHost = (host) => typeof host === 'string' && /(?:^|\.)mongodb\.net$/i.test(host);
      if (options.dbName !== 'cashrescue_ai' || options.credentials?.username !== 'cashrescue_app'
        || !(options.srvHost ? atlasHost(options.srvHost) : options.hosts.length && options.hosts.every(({ host }) => atlasHost(host)))
        || options.tls !== true || options.rejectUnauthorized === false || options.checkServerIdentity !== undefined) {
        throw new Error('Atlas account/database/TLS preflight failed.');
      }
      console.log('R4C.3 planned resources (not yet created): ' + Object.values(names).join(', '));
      template = mongoose.createConnection();
      userSchema = getUserModel(template).schema; ownerSchema = getOwnerLedgerModel(template).schema;
      await connect();
      ownership = createAuthCollectionOwnership({ token, marker, database: () => connection.db, assertBindings, assertAudit });
      await ownership.checkAbsent();
      console.log('R4C.3 read-only preflight passed: cashrescue_ai, dedicated readWrite account, verified TLS, complete bindings, five absent namespaces.');
      await ownership.createAll();
      await initializeRuntime();
    },
    async reconnect() {
      await stopServers(); await verifyAll();
      await connection.close();
      await connect(); await initializeRuntime();
    },
    async publicApp() { return startApp('public-demo'); },
    async close() {
      let result;
      try {
        await stopServers();
        if (ownership?.createdCount) {
          if (connection.readyState !== 1) await connect();
          result = await ownership.cleanup(validRecords);
          console.log(`R4C.3 cleanup verified: ${result.deletedRecords} run-owned records deleted; ${result.removedCollections}/5 exact empty collections removed and absent.`);
        } else console.log('R4C.3 cleanup: no live resources created.');
        assertAudit();
        console.log(`R4C.3 namespace audit passed: ${observed.size} isolated namespaces; ${commands} monitored commands; zero application namespace operations.`);
      } catch (error) {
        console.log('R4C.3 cleanup incomplete; remaining run-created resources: ' + (ownership?.pendingNames.join(', ') || 'none'));
        throw error;
      } finally {
        for (const item of clients) { await item.close(); if (item.readyState !== 0) throw new Error('Client close verification failed.'); closedClients += 1; }
        if (template) await template.destroy();
        console.log(`R4C.3 all ${closedClients} database connections closed.`);
      }
      return result;
    },
  };
}
