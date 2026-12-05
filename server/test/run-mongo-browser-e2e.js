import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createAuthAtlasHarness } from './helpers/auth-atlas-harness.js';
import { sanitizedAtlasError } from './helpers/auth-atlas-safety.js';
import { openAccountBrowser } from './helpers/headless-account-browser.js';
import { IDLE_MS, ABSOLUTE_MS } from '../src/auth/security.js';

// Explicit CLI entry only. The normal Vitest suite does not import this file.
// Reuse the R4C.3 isolation contract, namespace audit and UUID/marker cleanup.
process.env.CASHRESCUE_RUN_MONGO_AUTH_TESTS = '1';
process.env.CASHRESCUE_RUN_MONGO_TESTS = '0';
const port = 3016, origin = `http://127.0.0.1:${port}`;
const harness = createAuthAtlasHarness({ port });
const output = fileURLToPath(new URL(`../../tmp/r6-${harness.token}/`, import.meta.url));
const report = { cases: [], screenshots: [], cleanup: null, restart: 'HTTP server, Mongoose client and account runtime recreated in the same runner process' };
let browser, stage = 'local readiness', opened = false;
let checkpoint = '';
let userA, userB, analysisA, invoiceA, expenseA;
function check(value) { assert.equal(value, true); }
async function run(name, operation) {
  stage = name; checkpoint = ''; await harness.verifyAll(); await operation(); await harness.verifyAll();
  report.cases.push({ name, status: 'passed' }); console.log('R6 passed: ' + name);
}
async function picture(name) { report.screenshots.push(await browser.screenshot(name)); }
async function page(hash, heading) {
  await browser.goto(hash);
  await browser.waitFor(`document.querySelector('h1')?.textContent===${JSON.stringify(heading)}`);
}
async function signIn(label) {
  await page('login', 'Welcome back');
  await browser.fill('#email', harness.email(label)); await browser.fill('#password', harness.password);
  await browser.click('form button[type="submit"]');
  await browser.waitFor('document.querySelector("h1")?.textContent === "Cash flow overview"');
  await browser.waitFor('document.body.textContent.includes("Private workspace")');
}
async function register(label) {
  await page('register', 'Create your account');
  await browser.fill('#email', harness.email(label));
  await browser.fill('#password', harness.password); await browser.fill('#confirmPassword', harness.password);
  await browser.click('form button[type="submit"]');
  await browser.waitFor('document.querySelector("h1")?.textContent === "Welcome back"');
  await browser.waitFor('document.body.textContent.includes("does not confirm whether an account was created")');
}
async function logout() {
  await browser.button('Sign out');
  await browser.waitFor('document.querySelector("h1")?.textContent === "Welcome back"');
}
async function fields(values) {
  for (const [name, value] of Object.entries(values)) await browser.fill('#ledger-' + name, value);
}
async function assertForecast() {
  const response = await browser.api('analysis'); assert.equal(response.status, 200);
  const data = response.data;
  assert.equal(data.mode, 'account'); assert.equal(data.invoices.length, 1); assert.equal(data.expenses.length, 1);
  assert.equal(data.invoices[0].outstandingBalancePaise, 100_000);
  assert.equal(data.totals.expectedReceivablesPaise, 100_000);
  assert.equal(data.totals.upcomingExpensesPaise, 60_000);
  assert.equal(data.baseline.maximumShortfallPaise, 60_000);
  assert.equal(data.baseline.firstNegativeBalanceDate, '2026-12-08');
  assert.equal(data.baseline.days.at(-1).closingBalancePaise, 40_000);
  return data;
}

try {
  // Verify local resources before the harness is allowed to create anything.
  await access(new URL('../../client/dist/index.html', import.meta.url));
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
  await new Promise(resolve => probe.close(resolve));
  await mkdir(output, { recursive: true });
  browser = await openAccountBrowser({ origin, output });
  stage = 'Atlas safety preflight'; opened = true;
  await harness.open(); // Ping/roles/TLS + five absent namespaces + complete DI BEFORE writes.
  report.names = harness.names;

  await run('A: User A registers and signs in through React', async () => {
    await register('user-a'); await signIn('user-a');
    userA = await harness.user('user-a');
    check(Boolean(userA && userA.email === harness.email('user-a')));
    assert.equal((await browser.api('auth/me')).data.user.id, userA._id);
  });
  await run('B: Settings, invoice and partial receipt are saved through forms', async () => {
    await page('settings', 'Business settings'); await browser.button('Edit settings');
    await fields({ name: 'Fictional R6 Business A', openingBalancePaise: '0', forecastStartDate: '2026-12-05' });
    await browser.click('dialog button[type="submit"]');
    await browser.waitFor('!document.querySelector("dialog") && document.body.textContent.includes("Business settings saved.")');
    await page('invoices', 'Invoices'); await browser.button('Add invoice');
    await fields({ invoiceNumber: 'FICTIONAL-R6-001', customerName: 'Fictional Paper Finch', amountPaise: '1250.00', receivedPaise: '250.00', issueDate: '2026-12-05', dueDate: '2026-12-12' });
    await browser.click('dialog button[type="submit"]');
    await browser.waitFor('!document.querySelector("dialog") && document.body.textContent.includes("Invoice saved.")');
    const response = await browser.api('invoices');
    assert.equal(response.status, 200); invoiceA = response.data.invoices[0];
    assert.equal(invoiceA.amountPaise, 125_000); assert.equal(invoiceA.receivedPaise, 25_000);
    await picture('user-a-invoice');
  });
  await run('C: Expense, deterministic forecast and Mongo ledger agree', async () => {
    await page('expenses', 'Expenses'); await browser.button('Add expense');
    await fields({ label: 'Fictional workshop rent', category: 'rent', amountPaise: '600.00', dueDate: '2026-12-08' });
    await browser.click('dialog button[type="submit"]');
    await browser.waitFor('!document.querySelector("dialog") && document.body.textContent.includes("Expense saved.")');
    analysisA = await assertForecast(); expenseA = analysisA.expenses[0];
    const stored = await harness.native('ownerLedgerModel').findOne({ ownerId: userA._id });
    check(Boolean(stored && stored.snapshot.invoices[0].id === invoiceA.id && stored.snapshot.expenses[0].id === expenseA.id));
    await page('overview', 'Cash flow overview');
    await browser.waitFor('document.body.textContent.includes("₹600")');
    await picture('user-a-dashboard');
  });
  await run('D: Browser refresh restores the persisted account and ledger', async () => {
    const revision = analysisA.revision;
    await browser.reload();
    await browser.waitFor('document.querySelector("h1")?.textContent === "Cash flow overview"');
    assert.equal((await assertForecast()).revision, revision);
    assert.equal((await browser.api('auth/me')).data.user.id, userA._id);
    await picture('user-a-after-refresh');
  });
  await run('E: Fresh server, Mongo client and runtime load the same records', async () => {
    checkpoint = 'before logout';
    await logout();
    checkpoint = 'before persisted revision read';
    const revision = (await harness.native('ownerLedgerModel').findOne({ ownerId: userA._id })).snapshot.revision;
    checkpoint = 'before HTTP and Mongo restart';
    await harness.reconnect();
    checkpoint = 'before normal login after restart';
    await signIn('user-a');
    checkpoint = 'before forecast verification after restart';
    assert.equal((await assertForecast()).revision, revision);
    await picture('user-a-after-server-restart');
  });
  await run('F: Stale UI edits are rejected and never automatically replayed', async () => {
    await page('invoices', 'Invoices');
    await browser.click('[aria-label="Edit FICTIONAL-R6-001"]');
    await browser.fill('#ledger-customerName', 'Fictional stale edit must not save');
    const current = await browser.api('settings');
    assert.equal((await browser.api('expenses/' + expenseA.id, { method: 'PATCH', revision: current.data.revision, body: { label: 'Fictional workshop rent revised' } })).status, 200);
    await browser.click('dialog button[type="submit"]');
    await browser.waitFor('!document.querySelector("dialog") && document.body.textContent.includes("The ledger changed.")');
    assert.equal((await browser.api('invoices')).data.invoices[0].customerName, 'Fictional Paper Finch');
    await picture('stale-revision-recovered');
  });
  await run('G: User B registers into an independent empty ledger', async () => {
    await logout(); await register('user-b'); await signIn('user-b');
    userB = await harness.user('user-b'); check(userB._id !== userA._id);
    const response = await browser.api('analysis'); assert.equal(response.status, 200);
    assert.equal(response.data.invoices.length, 0); assert.equal(response.data.expenses.length, 0);
    check(response.data.business.id !== analysisA.business.id);
    assert.equal(response.data.baseline.maximumShortfallPaise, 0);
    await picture('user-b-empty-workspace');
  });
  await run('H: All financial API families enforce User B ownership', async () => {
    const revision = (await browser.api('settings')).data.revision;
    for (const type of ['invoices', 'expenses']) {
      const response = await browser.api(type + '?ownerId=' + userA._id);
      assert.equal(response.status, 200); assert.equal(response.data[type].length, 0);
    }
    const forgedSettings = await browser.api('settings?ownerId=' + userA._id);
    check(forgedSettings.data.business.id !== analysisA.business.id);
    for (const [type, id] of [['invoices', invoiceA.id], ['expenses', expenseA.id]]) {
      for (const method of ['PATCH', 'DELETE']) {
        const options = { method, revision, ...(method === 'PATCH' && { body: { status: 'cancelled' } }) };
        const foreign = await browser.api(type + '/' + id, options);
        const absent = await browser.api(type + '/' + randomUUID(), options);
        assert.equal(foreign.status, 404); assert.deepEqual(foreign.data, absent.data);
      }
    }
    assert.equal((await browser.api('analysis/simulate', { method: 'POST', body: { revision, actions: [{ invoiceId: invoiceA.id, amountPaise: 100 }] } })).status, 404);
    assert.equal((await browser.api('invoices/' + invoiceA.id + '/reminder-draft', { method: 'POST', body: { revision, language: 'en' } })).status, 404);
    const oldAnalysis = await browser.api('analysis');
    check(!JSON.stringify(oldAnalysis.data).includes(invoiceA.id));
    assert.equal((await browser.api('ai/status')).data.configured, false);
    assert.equal((await browser.api('demo/reset', { method: 'POST' })).status, 403);
    const stored = await harness.native('ownerLedgerModel').findOne({ ownerId: userA._id });
    assert.equal(stored.snapshot.invoices[0].customerName, 'Fictional Paper Finch');
    assert.equal(stored.snapshot.expenses[0].status, 'scheduled');
  });
  await run('I: CSRF and required/current revisions reject unsafe writes', async () => {
    const before = (await browser.api('settings')).data.revision;
    const body = { label: 'Fictional rejected expense', category: 'rent', amountPaise: 100, dueDate: '2026-12-08', status: 'scheduled' };
    const csrf = await browser.api('expenses', { method: 'POST', body, revision: before, csrf: false });
    assert.equal(csrf.status, 403); assert.equal(csrf.data.error.code, 'CSRF_INVALID');
    assert.equal((await browser.api('expenses', { method: 'POST', body })).status, 400);
    assert.equal((await browser.api('expenses', { method: 'POST', body, revision: randomUUID() })).status, 409);
    assert.equal((await browser.api('settings')).data.revision, before);
    assert.equal((await browser.api('expenses')).data.expenses.length, 0);
  });
  await run('J: Logout revokes the Mongo session and blocks replay', async () => {
    const cookie = await browser.sessionCookie(), key = harness.sessionKey(cookie);
    await logout();
    assert.equal((await browser.api('analysis')).status, 401);
    assert.equal(await harness.native('sessions').findOne({ _id: key }), null);
    check(Boolean(await harness.native('revocations').findOne({ _id: key })));
    assert.equal((await harness.browser(cookie).request('auth/me')).status, 401);
    await picture('logged-out');
  });
  await run('K: Idle and absolute expiry are enforced before TTL cleanup', async () => {
    for (const kind of ['idle', 'absolute']) {
      await signIn('user-a');
      const key = harness.sessionKey(await browser.sessionCookie());
      const record = await harness.native('sessions').findOne({ _id: key });
      const value = JSON.parse(record.session), now = Date.now();
      assert.equal(value.auth.userId, userA._id);
      value.auth.authenticatedAt = now - (kind === 'absolute' ? ABSOLUTE_MS + 1000 : IDLE_MS + 60_000);
      value.auth.lastSeenAt = kind === 'idle' ? now - IDLE_MS - 1000 : now;
      const future = new Date(now + IDLE_MS); value.cookie.expires = future.toISOString();
      await harness.native('sessions').updateOne({ _id: key, session: record.session }, { $set: { session: JSON.stringify(value), expires: future } });
      check(Boolean(await harness.native('sessions').findOne({ _id: key })));
      await browser.reload();
      await browser.waitFor('document.querySelector("h1")?.textContent === "Welcome back"');
      assert.equal((await browser.api('analysis')).status, 401);
      await picture(kind + '-session-expired');
    }
  });
} catch (error) {
  report.cases.push({ name: stage, status: 'failed' });
  const safeReasons = ['Browser state did not become ready.', 'Browser evaluation failed.', 'Browser control unavailable.', 'Browser button unavailable.', 'Browser command timeout.', 'Browser command failed.'];
  if (safeReasons.includes(error.message)) console.error('R6 browser diagnostic: ' + error.message);
  if (checkpoint) console.error('R6 checkpoint: ' + checkpoint);
  if (browser) {
    try {
      const safeState = await browser.evaluate(`({heading:document.querySelector('h1')?.textContent,hash:location.hash,logoutError:document.body.textContent.includes('server sign-out could not be confirmed'),outage:document.body.textContent.includes('temporarily unavailable'),rateLimited:document.body.textContent.includes('Too many attempts')})`);
      console.error('R6 page state: ' + JSON.stringify(safeState));
    } catch { console.error('R6 page state unavailable.'); }
  }
  console.error('R6 failed at ' + stage + '. ' + sanitizedAtlasError(error).message);
  process.exitCode = 1;
} finally {
  try { if (browser) await browser.close(); }
  catch { console.error('R6 browser closure could not be confirmed.'); process.exitCode = 1; }
  try { if (opened) report.cleanup = await harness.close(); }
  catch (error) { console.error(sanitizedAtlasError(error).message); process.exitCode = 1; }
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log('R6 sanitized report: ' + join(output, 'report.json'));
}
