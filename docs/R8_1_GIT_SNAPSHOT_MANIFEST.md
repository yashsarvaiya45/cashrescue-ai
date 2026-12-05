# R8.1 — Proposed Git snapshot manifest

Prepared 5 December 2026 for a college/portfolio handoff. This is a proposed exact-path review list, not staging authorization or a committed release. No staging, commit, push, deployment, Atlas connection or Gemini request was performed.

## Scope and status

At entry: 67 tracked files, 22 modified tracked files, 73 untracked files, and zero staged changes. The untracked set comprised 61 source/test/docs files and 12 unreviewed media files. This new manifest adds one documentation candidate.

Proposed snapshot: retain 67 tracked files and review 62 additions, for 129 exact file paths. Modified tracked files below are included once within the tracked total. Required application additions must be included together; a current working-tree build is not proof that the existing Git index can reproduce it.

R8 audit findings addressed in README: stale 117-test count, missing account-mode instructions, legacy startup ambiguity, memory-preview/Mongo distinction, absent auth architecture and missing evidence boundaries. R8 was a chat audit, not a separate on-disk report. Only README and this manifest were edited in R8.1; other modified/untracked application files predate this documentation task.

## Modified tracked files to review

```text
README.md
client/package.json
client/src/Dashboard.jsx
client/src/api.js
client/src/components/AiTools.jsx
client/src/components/LedgerWorkspace.jsx
client/src/components/Modal.jsx
client/src/main.jsx
client/src/styles.css
package-lock.json
package.json
server/.env.example
server/package.json
server/src/ai/gemini.js
server/src/app.js
server/src/config/env.js
server/src/index.js
server/src/ledger/service.js
server/src/routes/ai.js
server/src/routes/analysis.js
server/src/routes/ledger.js
server/test/ai.integration.test.js
```

## New required source, tests and documentation

```text
client/src/Application.jsx
client/src/LandingPage.jsx
client/src/auth/ApiContext.jsx
client/src/auth/AuthPages.jsx
client/src/auth/session-controller.js
client/src/auth/validation.js
client/src/landing.css
docs/R2_OWNER_REPOSITORY.md
docs/R3D_MONGO_TESTS.md
docs/R4B_IDENTITY_FOUNDATION.md
docs/R4C2_AUTH_STORAGE_BINDINGS.md
docs/R4C3_ATLAS_AUTH_VERIFICATION.md
docs/R4C_SESSION_AUTHENTICATION.md
docs/R4D_AUTHENTICATED_FINANCIAL_API.md
docs/R4E_FRONTEND_AUTHENTICATION.md
docs/R6_MONGO_BROWSER_E2E.md
docs/R7_1_AI_LIFECYCLE.md
docs/R7_2_LIVE_GEMINI_VERIFICATION.md
docs/R7_GEMINI_VERIFICATION.md
docs/R8_1_GIT_SNAPSHOT_MANIFEST.md
server/src/auth/identity.js
server/src/auth/passwords.js
server/src/auth/runtime.js
server/src/auth/security.js
server/src/auth/session-auth.js
server/src/auth/storage-bindings.js
server/src/auth/user-model.js
server/src/auth/user-repository.js
server/src/ledger/account-service.js
server/src/ledger/owner-repository.js
server/src/routes/account.js
server/test/account-financial.integration.test.js
server/test/account-mode.test.js
server/test/account-startup.test.js
server/test/ai-lifecycle.integration.test.js
server/test/auth-atlas-safety.test.js
server/test/auth-bindings.integration.test.js
server/test/auth-bindings.test.js
server/test/auth-storage.test.js
server/test/auth.integration.test.js
server/test/auth.mongo.integration.test.js
server/test/frontend-ai.test.jsx
server/test/frontend-auth-http.test.js
server/test/frontend-auth.test.jsx
server/test/frontend-session.test.js
server/test/gemini-adapter.test.js
server/test/helpers/account-fixture.js
server/test/helpers/auth-atlas-harness.js
server/test/helpers/auth-atlas-safety.js
server/test/helpers/auth-fixture.js
server/test/helpers/auth-storage-double.js
server/test/helpers/headless-account-browser.js
server/test/identity.test.js
server/test/owner.mongo.integration.test.js
server/test/owner.repository.test.js
server/test/password-failures.test.js
server/test/passwords.test.js
server/test/run-mongo-auth-tests.js
server/test/run-mongo-browser-e2e.js
server/test/run-mongo-tests.js
server/test/serve-account-preview.js
server/vitest.config.js
```

These include the landing/auth UI imported by main.jsx, backend identity/session/storage/owner modules, their helpers/tests, startup scripts and phase reports. Do not add just the README while leaving runtime imports untracked. The internal live-test helpers are source code, not generated live output; retain them for the existing opt-in scripts. No live test is authorized by inclusion in Git.

## Existing tracked files to retain

```text
.gitattributes
.gitignore
AGENTS.md
client/.env.example
client/index.html
client/src/components/ForecastChart.jsx
client/src/components/RescueSimulator.jsx
client/src/components/ui.jsx
client/src/format.js
client/vite.config.js
design-system/cashrescue-ai/MASTER.md
docs/DEMO_SCRIPT.md
docs/DEPLOYMENT.md
docs/FINAL_QA.md
docs/JUDGE_QA.md
docs/PLAN.md
docs/SCHEDULE.md
docs/SUBMISSION_CHECKLIST.md
docs/images/cash-flow-dashboard.png
docs/images/invoice-management.png
docs/images/mobile-dashboard.png
docs/images/rescue-simulator.png
output/pdf/synthetic-invoice.pdf
server/fixtures/synthetic-business.js
server/src/ai/drafts.js
server/src/ai/extraction.js
server/src/ai/upload.js
server/src/config/database.js
server/src/domain/calendar.js
server/src/domain/forecast.js
server/src/domain/ledger-input.js
server/src/domain/models.js
server/src/domain/money.js
server/src/domain/rescue.js
server/src/ledger/errors.js
server/src/ledger/repository.js
server/src/routes/sandbox.js
server/test/analysis.integration.test.js
server/test/forecast.test.js
server/test/ledger.integration.test.js
server/test/ledger.repository.test.js
server/test/production.integration.test.js
server/test/rescue.test.js
server/test/sandbox.integration.test.js
server/test/workspace-startup.test.js
```

## Reviewed asset allowlist

```text
docs/images/cash-flow-dashboard.png
docs/images/invoice-management.png
docs/images/mobile-dashboard.png
docs/images/rescue-simulator.png
output/pdf/synthetic-invoice.pdf
```

These five assets are already tracked and explicitly allowed by .gitignore. They are referenced by the app/README or are the reviewed fictional invoice. Keep those exact paths; do not force-add other PNG/PDF/output directories. The root lockfile and both workspace package manifests belong in the same snapshot. client/.env.example and server/.env.example contain placeholders/non-secret defaults and should remain included; real .env files must not.

## Exclude from this snapshot

Never include server/.env, real .env variants, keys/certificates, credentials, local settings, business/customer uploads or database exports. Existing ignored areas include .agents/, node_modules/ (root/workspaces), client/dist/, output/phase-7.5/, tmp/, local browser profiles, logs and generated test/build output. .codex/, .aws/ and credential-file patterns are also ignored.

All tmp/ contents are excluded, including R6/R7.2/R8 screenshots, generated invoices, browser profiles, live/dry-run JSON reports, the exhausted live-run claim and R8.1 verification metadata. Sanitized narrative phase reports under docs/ are proposed additions; temporary machine output is not. R7.2 temporary runner code remains excluded; reproducible future live tooling needs separate review and live-call authorization.

Additional ignored, unapproved screenshots observed: docs/images/dashboard-desktop.png and docs/images/rescue-mobile.png. These are not in the reviewed four-image allowlist.

Explicitly exclude these currently UNIGNORED media files; their contents have not been reviewed for publication:

```text
video-demo/recordings/01-introduction.mp4
video-demo/recordings/02-cash-crisis.mp4
video-demo/recordings/03-rescue-solver.mp4
video-demo/recordings/04-simulation.mp4
video-demo/recordings/05-gemini-ai-invoice-scanner.mp4
video-demo/recordings/06-closing.mp4
video-demo/voiceover/01-intro.mp3.mp3
video-demo/voiceover/02-cash-crisis.mp3.mp3
video-demo/voiceover/03-rescue-solver.mp3.mp3
video-demo/voiceover/04-simulation.mp3.mp3
video-demo/voiceover/05-gemini-ai.mp3.mp3
video-demo/voiceover/06-closing-short.mp3.mp3
```

## Is .gitignore sufficient?

For current local secrets, dependencies, builds, browser profiles and temporary outputs: the relevant patterns are present. server/.env is ignored and not tracked; no tracked file is currently classified as ignored. Ignore rules do not remove an already tracked secret from history. A full historical secret audit was not performed.

The gap is video-demo/: its MP4/MP3 files are visible to Git, so git add . or git add -A would include them. A narrow future rule /video-demo/ would make bulk staging safer, but .gitignore is configuration and was NOT modified under this documentation-only scope. Request/approve that change separately, or use only exact reviewed paths and leave all video-demo files unselected. Do not use force-add to bypass exclusions.

Secret review: exact current configured secret literals and Google-key patterns were checked in publish-candidate text files without printing values. The built text assets were checked for configured secret literals. These checks do not prove that every possible secret, old key or private data item is absent; review diffs/new files before staging. Synthetic credentials/hashes in test fixtures are deliberate fictional inputs, not deployment credentials.

## Verification and command mapping

- Root npm.cmd test delegates to the server Vitest suite. Both live Mongo opt-in flags are set to 0 during verification. Baseline: 389 passed, 0 failed, 22 skipped (10 owner + 12 auth live cases).
- Root npm.cmd run build delegates to the client Vite build. The preview then serves client/dist; it does not provide Vite hot reload.
- Root npm.cmd run dev uses concurrently to launch dev:server and dev:client. Without explicit account mode, a configured URI selects legacy singleton database mode.
- dev:server runs Node watch on server/src/index.js; dev:client runs Vite. Vite binds 127.0.0.1:5174 and proxies /api to port 3001 by default.
- Root npm.cmd start delegates to Express startup; it does not start Vite. Public and real account modes must be selected before invoking startup.
- Memory preview commands point to the existing server/test/serve-account-preview.js; public-demo/account modes are accepted, loopback-only and do not load dotenv or configure Atlas/Gemini.
- Existing live owner command is workspace-scoped: npm.cmd run test:mongo --workspace @cashrescue/server. Root test:mongo:auth and test:mongo:browser exist. None were run.

Final R8.1 results: full regression 389 passed / 0 failed / 22 skipped; production build passed; git diff --check passed. README commands were checked against actual package scripts, configuration and preview argument handling. Startup commands were not executed against real Atlas. npm ci was not rerun; a future reviewed clean-checkout install remains a separate reproducibility check.

Final inventory: 67 tracked files (22 modified), 74 untracked files (62 proposed additions plus 12 excluded media), and zero staged paths. Hash checks confirmed application sources, package manifests/lockfile, environment files and .gitignore unchanged during this phase. The Git index bytes also remained unchanged. The scan covered 122 candidate text files, including current configured secret literals and encoded/decoded URI passwords, with no matches; the three built JS/CSS assets contained no configured secret literal. No secret value was printed.

## Next owner-controlled step

Review the documentation and this exact-path manifest before manually selecting any files:

```powershell
Set-Location E:\cashrescue-ai
git diff -- README.md
git status --short --untracked-files=all
git diff --cached --name-status
```

The cached diff should still be empty at this handoff. Later staging/commits/pushes/deployment are solely the owner's actions. Once you manually select reviewed paths, inspect the staged name list and diff before committing; exclude video-demo, secrets and generated artifacts. No git add command was executed or is required to review this manifest.

Hinglish: working folder mein feature chalna aur Git snapshot complete hona alag cheezein hain. Required auth/landing files ko saath review karna hai; .env, browser profiles aur recordings ko snapshot mein nahi lena. Abhi staging area untouched hai.
