# R6 — Isolated MongoDB account browser verification

Verified on 5 December 2026 against the built React application, Express account runtime and real MongoDB Atlas. Account mode remains local-only and opt-in. No application authentication, financial calculation or deployment code changed in this phase.

## Run locally

1. Confirm the current machine's public IPv4 is authorized in Atlas. Keep the existing restricted application account and verified TLS configuration.
2. Run `npm run build` from the repository root.
3. Run `npm run test:mongo:browser` explicitly. This command performs real synthetic writes after its isolation preflight; the normal test suite does not run it.

The runner requires installed Microsoft Edge at the Windows path in `server/test/helpers/headless-account-browser.js`, Node's existing WebSocket support, and free loopback port 3016. It uses a separate temporary browser profile. It loads only the required Mongo URI from the existing server environment file without changing that file or logging its contents. No new dependency is required.

## Isolation and cleanup contract

The runner reuses the R4C.3 harness rather than default account startup. Before any write it verifies the intended database, application identity, restricted roles, TLS, complete five-resource bindings and absence of every target namespace. Models are compiled from disconnected schema templates directly into injected temporary collections.

One random run ID selects five `cashrescue_test_r4c_<run-id>_*` collections: users, sessions, revocations, rate limits and ledgers. The prefix is retained from the existing safety contract. Indexes and login provisioning use only those injected resources. Each collection's UUID and run marker are checked before cleanup; records must also match the synthetic account and resource validation rules. Cleanup deletes individually verified records, removes only exact empty run-owned collections, and verifies their absence. Command monitoring rejects application namespace operations. All Mongo connections close in the finalizer.

Do not run the normal account startup, use application collection names, disable TLS, or supply live Gemini configuration for this test. The isolated runtime does not configure Gemini. Do not reuse test browser profiles for ordinary browsing.

## Verified results

The successful run ID was `922646e0c8334a15b3264b92033b6971`. Its sanitized JSON report and nine screenshots are under `tmp/r6-922646e0c8334a15b3264b92033b6971/`, ignored by Git.

| Case | Result |
| --- | --- |
| A: Register and sign in User A through React forms | Passed |
| B: Save settings, invoice and partial receipt through forms | Passed |
| C: Save expense; compare forecast API and actual Mongo ledger | Passed |
| D: Refresh restores authenticated account and persisted data | Passed |
| E: Fresh HTTP server, Mongo client and account runtime load the same records after normal login | Passed |
| F: Stale UI edit returns conflict and never automatically replays | Passed |
| G: User B registers into a separate empty ledger | Passed |
| H: Forged ownership and foreign record IDs cannot expose or modify User A's records | Passed |
| I: Missing CSRF, missing revision and stale revision reject writes | Passed |
| J: Logout removes session, persists revocation and rejects old-cookie replay | Passed |
| K: Idle and absolute expiry deny access before Mongo TTL cleanup | Passed |

User A's fictional invoice was INR 1,250 with INR 250 already received. The resulting INR 1,000 outstanding receivable and INR 600 expense produced a first shortfall on 8 December 2026, a maximum shortage of INR 600 and final forecast balance of INR 400. Assertions use integer paise. User B had a different user UUID and business UUID, no invoices or expenses, and zero forecast shortage.

Foreign and random missing invoice/expense IDs produced the same 404 responses. Ownership probes also covered settings, analysis, simulation and reminder routes. Demo reset stayed forbidden in account mode and Gemini remained unconfigured. These selected endpoint probes do not constitute an exhaustive penetration test.

Final successful-run cleanup removed 18 synthetic records and all five exact collections. The harness completed namespace and connection-closure checks. A separate read-only exact-name audit checked the 20 namespaces from all four attempts and found zero remaining collections; it read no application documents. Earlier browser focus and shutdown issues were confined to test tooling and those attempts were also cleaned up.

Regression verification: **356 passed, 0 failed, 22 skipped**. The skipped tests are the separately opt-in repository/auth Atlas suites; they were not rerun by the default regression command. R6's 11 live cases are reported separately. Production build passed. `git diff --check` passed.

## Tooling changes and limits

- Root and server package scripts expose the explicit `test:mongo:browser` entry point.
- `server/test/run-mongo-browser-e2e.js` orchestrates the real forms, browser-session security probes, assertions, screenshots and final cleanup.
- `server/test/helpers/headless-account-browser.js` controls an isolated headless Edge instance. Foreground-focus emulation avoids headless OS focus jitter; authentication protections remain intact.
- `server/test/helpers/auth-atlas-harness.js` accepts an internal test port while preserving its original defaults, and closes only its own server sockets during shutdown.

The restart test recreates Express, Mongoose and the account runtime inside the same runner process, retaining the synthetic session secret. It is not an operating-system Node process restart or a deployment recovery test. Expiry is exercised by aging only isolated test session timestamps while retaining future TTL dates; the test does not wait 30 minutes or eight hours. Browser coverage is desktop Edge; mobile, other browsers, cross-tab behavior, deployed HTTPS cookies and live Gemini are not newly verified here. Existing public-demo regression tests pass, but this runner does not open a second public-demo browser workflow.

Next safe verification, if approved: a subprocess restart with a test-only secret retained securely across child processes, followed by broader browser coverage. Public account deployment still requires its own release review. No production-readiness claim follows from this local run.
