# CashRescue AI

**See a cash shortfall coming. Test which earlier invoice payments could close the gap.**

CashRescue AI is a MERN + Gemini college/portfolio project. It models 30 days of cash flow for Indian small businesses and compares the baseline with hypothetical early collections. It began as Finovators' solo Arthaton 2026 entry and now includes authenticated local owner workspaces. It is not a publicly launched business, banking service or payment product. All examples and demonstrations use fictional data.

[Git snapshot review](docs/R8_1_GIT_SNAPSHOT_MANIFEST.md) · [Mongo browser verification](docs/R6_MONGO_BROWSER_E2E.md) · [Live Gemini verification](docs/R7_2_LIVE_GEMINI_VERIFICATION.md) · [Design system](design-system/cashrescue-ai/MASTER.md)

## Problem and target users

A business can have enough outstanding invoices to cover payroll or rent and still run out of cash before customers pay. CashRescue AI is designed for owners and finance operators at small Indian businesses who track receivables, scheduled expenses, and opening cash.

## Key features

- A 30-day cash forecast with the first shortage date, projected closing balance, and maximum shortfall.
- An editable INR ledger for invoices, partial payments, and expenses.
- The Reverse Cash-Flow Rescue Solver recommends early collection amounts and compares daily balances across the full forecast.
- An independent public sandbox with fictional data, reset, and labeled explanation and reminder templates.
- Local Gemini invoice extraction with human review, English and Hindi explanations, and editable copy-only reminder drafts.
- Local registration, login and logout using Argon2id passwords and server-side Mongo sessions.
- One private business ledger per authenticated user, owner-scoped queries, protected workspace rendering and revision-based write conflicts.
- Responsive landing/auth screens and session recovery that cancels superseded private requests without automatically replaying financial mutations.

## Screenshots

Actual application screenshots from the production build running locally with the fictional Copper Kite Stationery ledger. These illustrate 13 November–12 December 2026; the figures are historical sample data, not customer results.

![Dashboard showing the first projected cash shortfall, four forecast metrics and the rescue summary](docs/images/cash-flow-dashboard.png)

<details>
<summary>Rescue simulator, invoice management and mobile dashboard</summary>

![Rescue simulator comparing baseline and rescued daily balances against the zero threshold](docs/images/rescue-simulator.png)

![Invoice management with expected payment dates, outstanding amounts and the AI invoice scanner](docs/images/invoice-management.png)

<img src="docs/images/mobile-dashboard.png" alt="Mobile dashboard showing the first shortage date and Explore rescue action" width="375">

</details>

## Reverse Cash-Flow Rescue Solver

The solver starts from days with a projected negative close and finds open, already-issued invoices whose receipt dates could move early enough to improve those days. It assumes early collection two calendar days after forecast start. It evaluates full and trimmed partial collections across subsets of up to ten ranked candidates, reruns the same forecast engine, and ranks improving scenarios across all 30 days. A partial collection moves only the selected amount. The remainder stays on the original expected date. A later shortfall remains visible in the chart and daily table.

Scenarios with no projected shortfalls rank first. For partial rescues, the solver prioritizes a smaller maximum remaining shortfall. The simulator reports the result on the first baseline crisis date separately from remaining shortfalls across the full period.

## Financial calculation methodology

All authoritative money values are safe integer INR paise. Dates use validated ISO calendar dates with Asia/Kolkata as the business time zone. Day one is the forecast start date. Each daily close adds expected receipts and subtracts scheduled expenses, so same-day cash flows are netted. An invoice uses its expected collection date or falls back to its due date. Overdue receivables without a usable future date are flagged and left unscheduled. Overdue scheduled expenses are included on day one. Paid and cancelled items are excluded from future movements. The lowest daily close below zero determines the maximum projected shortfall.

## Technology stack and architecture

React, Vite, Tailwind CSS and Recharts provide the browser interface. Express/Node.js and Zod validate requests. Mongoose persists local account data in MongoDB. The official Google GenAI SDK sits behind a server-side adapter. Vitest covers the domain, APIs, identity, frontend and failures. Public, preview, account and legacy modes have distinct persistence/security boundaries.

~~~mermaid
flowchart TD
    B["React landing, auth pages and workspace"] -->|"Same-origin API"| E["Express and Zod"]
    E --> P["PUBLIC_DEMO: per-tab fictional snapshots"]
    E --> A["Account: session, CSRF, trusted req.user"]
    E --> L["Legacy: memory or singleton Mongo ledger"]
    A --> O["Request-local owner service and repository"]
    O --> M["Mongo: users, sessions, revocations, limits, owner ledgers"]
    P --> F["Pure integer-paise forecast and Rescue Solver"]
    O --> F
    L --> F
    P --> T["Labeled templates; no live Gemini"]
    O --> G["Private Gemini: extraction and wording choices"]
    L --> G
    G --> D["Unsaved draft / grounded text"]
    D --> C["Human review and explicit invoice confirmation"]
~~~

### Authentication and owner isolation

The authenticated User UUID becomes `ownerId` through trusted server middleware, never through a client-supplied owner field. Financial requests receive fresh owner-bound services; owner-specific caches are not shared. Updates match ledger identity, owner and expected revision, preventing two competing writes from replacing the same revision. Foreign and nonexistent record IDs share an unavailable-resource response.

Passwords use Argon2id. Login rotates the session ID. Cookies are HttpOnly, host-only, SameSite=Lax and Secure over HTTPS. The server enforces a 30-minute idle limit, eight-hour authenticated lifetime, revocation, disabled-account status and authVersion. Mutations, uploads and AI calls require session-bound CSRF and the configured exact origin. Persistent login throttles and bounded hash concurrency fail closed on storage outages. Password hashes are excluded from ordinary queries and API DTOs; browser credentials are not stored in localStorage or sessionStorage.

See [session design](docs/R4C_SESSION_AUTHENTICATION.md), [internal storage bindings](docs/R4C2_AUTH_STORAGE_BINDINGS.md), [owner-authorized APIs](docs/R4D_AUTHENTICATED_FINANCIAL_API.md) and [frontend session handling](docs/R4E_FRONTEND_AUTHENTICATION.md).

### AI architecture

Gemini extracts draft invoice fields from a PDF, PNG, or JPEG up to 5 MiB in local mode. The app validates the structured response, and the user confirms the invoice details and collection-date assumption before saving. For explanations and reminders, Gemini chooses approved wording options. The server inserts dates, figures, and transaction labels from the ledger and deterministic engine. Public mode returns labeled templates and leaves the provider disabled.

Upload MIME/signature checks are basic admission checks, not malware scanning. Invoice bytes remain transient in memory. The adapter uses a 35-second deadline and one SDK attempt. Router-local defaults are 12 admissions/minute and two concurrent slots; disconnect cancellation does not release a slot until its work settles. There are no provider tools that save records or send messages. See [AI verification](docs/R7_GEMINI_VERIFICATION.md) and [cancellation lifecycle](docs/R7_1_AI_LIFECYCLE.md).

## Windows installation

Use Node.js 22.12 or later; Node 24.16.0 was used for recorded verification. In PowerShell use `npm.cmd` if execution policy blocks `npm.ps1`.

~~~powershell
Set-Location E:\cashrescue-ai
npm.cmd ci
~~~

Install once for a fresh checkout or after the lockfile changes. Credentials are unnecessary for installation, ordinary tests or the memory preview. A fresh clean-checkout install was not exercised in R8.1; the installed working tree was tested and built.

## Choose a startup mode

| Mode | Data lifetime | Account login | Live Gemini |
| --- | --- | --- | --- |
| PUBLIC_DEMO | Fictional per-tab edits; refresh resets them | No account routes | Disabled; templates |
| Memory-only account preview | Users/sessions/ledgers disappear on server stop | Real auth handlers with test storage | Disabled |
| Real local account mode | Configured MongoDB persistence | Session and owner-bound APIs | Optional private configuration |
| Legacy local mode | Shared memory or singleton Mongo ledger | No account login | Optional private configuration |

**Bare `npm.cmd run dev` does not enable authentication.** With `ACCOUNT_MODE=false` and a nonempty `MONGODB_URI`, it starts legacy singleton database mode. Without account mode or a URI, it starts the seeded memory ledger. Legacy mode is not a private multi-user workspace. Choose settings before starting it.

Use a fresh terminal when switching modes: inherited environment settings take precedence over values loaded from `server/.env`. The commands below are instructions for the owner; R8.1 did not start the real database runtime.

### 1. PUBLIC_DEMO: fictional sandbox

Normal development entry, with explicit mode selection:

~~~powershell
Set-Location E:\cashrescue-ai
$env:NODE_ENV = 'development'
$env:HOST = '127.0.0.1'
$env:PORT = '3001'
$env:PUBLIC_DEMO = 'true'
$env:ACCOUNT_MODE = 'false'
Remove-Item Env:PUBLIC_ORIGIN -ErrorAction SilentlyContinue
npm.cmd run dev
~~~

Open `http://127.0.0.1:5174/`, then **Try Demo**; direct `#overview` also works. Public mode ignores MongoDB/Gemini credentials, disables uploads/account routes and uses labeled templates. Each tab's edits are independent and reset on refresh. Review any `PUBLIC_ORIGIN` in the local file too: removing a process override does not remove a file value. The shipped example leaves it commented out.

For a loopback sandbox preview that never loads `.env`, use:

~~~powershell
npm.cmd run build
node server/test/serve-account-preview.js public-demo 3006
~~~

Open `http://127.0.0.1:3006/`. This is a test preview, not deployment. The historical [deployment handoff](docs/DEPLOYMENT.md) needs review before hosting; explicitly keep `ACCOUNT_MODE=false` for a public sandbox.

### 2. Memory-only account preview: no Atlas or live AI

~~~powershell
Set-Location E:\cashrescue-ai
npm.cmd run build
node server/test/serve-account-preview.js account 3005
~~~

Open `http://127.0.0.1:3005/#login`. Register fictional credentials and sign in separately. This test-only entry never loads `server/.env`, opens a Mongo connection or configures Gemini. It serves the built React client with memory-backed users, sessions and owned ledgers. Refresh can retain the session while the process runs; Ctrl+C discards its accounts and data. Rebuild after client changes. This preview does not prove Mongo persistence.

### 3. Real MongoDB-backed local account mode

**Real database effects:** startup can create authentication collections and indexes. Registration/login and subsequent use can create users, sessions, revocations, rate counters and owned ledgers in the configured Atlas database. This is normal application startup, not an isolated live-test runner. Use only a database you are authorized to access/change.

Privately configure an Atlas-generated `MONGODB_URI` explicitly selecting `cashrescue_ai`, a database-restricted application account, verified TLS and the correct network access entry. Do not invent seed hosts/replica-set values or weaken certificate/hostname checks. If `server/.env` already exists, **do not overwrite it**. On a fresh checkout only, manually copy `server/.env.example` and privately configure the required values. Keep `PUBLIC_ORIGIN` absent from private account configuration.

In a fresh PowerShell terminal:

~~~powershell
Set-Location E:\cashrescue-ai
$env:NODE_ENV = 'development'
$env:HOST = '127.0.0.1'
$env:PORT = '3001'
$env:PUBLIC_DEMO = 'false'
$env:ACCOUNT_MODE = 'true'
$env:ACCOUNT_ORIGIN = 'http://127.0.0.1:5174'
Remove-Item Env:PUBLIC_ORIGIN -ErrorAction SilentlyContinue
if (-not $env:SESSION_SECRET) {
  $env:SESSION_SECRET = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"
}
npm.cmd run dev
~~~

Open **`http://127.0.0.1:5174/#login`** for this Vite setup. The existing server file supplies the URI; account startup validates required configuration and fails closed without a singleton fallback. New users get empty private ledgers; legacy data is not migrated. Gemini is optional and its actions can consume quota/send the selected fictional document to the provider.

The generated secret remains in this terminal across watch restarts. A new terminal may generate a new secret and invalidate old sessions; persisted accounts/ledgers remain. For stable sessions across terminals, privately manage a stable random server secret. Never print or commit it.

If you already keep a stable secret in `server/.env`, omit the generation block above so Node can load that file's value; alternatively set your stable process-level secret before the block. The block intentionally prefers a generated process-level secret over any file value.

**One npm command starts both:** `npm.cmd run dev` launches API port 3001 and Vite port 5174. Alternatively use `npm.cmd run dev:server` in the configured backend terminal and `npm.cmd run dev:client` in another terminal. Vite proxies `/api` to port 3001. If changing ports, align `API_PROXY_TARGET` and the exact browser `ACCOUNT_ORIGIN`.

`npm.cmd run build` builds the client. `npm.cmd start` starts Express, not Vite. For a built private workspace served directly by Express, configure its browser origin (e.g. `http://127.0.0.1:3001`) as `ACCOUNT_ORIGIN`. Production account mode requires HTTPS; public private-workspace hosting remains outside the approved scope.

### Environment configuration

| Variable | Use |
| --- | --- |
| NODE_ENV | Set to production when serving the built frontend. Startup requires the frontend build in this mode. |
| PUBLIC_DEMO | Set to true for the isolated public sandbox. |
| ACCOUNT_MODE | Explicit local-only opt-in; false by default. Cannot coexist with PUBLIC_DEMO. |
| ACCOUNT_ORIGIN | Exact loopback browser origin, no trailing slash; use http://127.0.0.1:5174 for default Vite development. |
| SESSION_SECRET | Private random 43–256-character non-whitespace account secret; retain it for stable sessions. |
| HOST and PORT | Defaults are 127.0.0.1 and 3001. Hosted public mode binds to 0.0.0.0 and uses the provider's PORT. |
| PUBLIC_ORIGIN | Optional exact origin for public mode behind managed ingress. Include the scheme and omit the trailing slash. |
| MONGODB_URI | Server-only persistence configuration. Account mode requires cashrescue_ai and verified remote TLS. Empty selects memory only when account mode is false. |
| GEMINI_API_KEY | Optional private server key for live AI. Never expose it through VITE_ variables, logs or screenshots. |
| GEMINI_MODEL | Code/example default: gemini-3.8-flash. R7.2 used gemini-3.1-flash-lite. Historical success/key presence does not guarantee future access or quota. |
| API_PROXY_TARGET | Optional Vite development override if the local API changes port. |

Secrets belong only in the server environment; `server/.env` is Git-ignored. `client/.env.example` contains a non-secret proxy setting. Illustration only, not working credentials or instructions to overwrite an existing file:

~~~dotenv
MONGODB_URI=<Atlas-generated-URI-explicitly-selecting-cashrescue_ai>
SESSION_SECRET=<your-private-random-secret>
GEMINI_API_KEY=<your-private-Gemini-key>
~~~

Keep a hosted public sandbox free of database/Gemini secrets. Hosted HTTPS and ingress behavior require separate review and approval.

### Tests and production build

~~~powershell
Set-Location E:\cashrescue-ai
$env:CASHRESCUE_RUN_MONGO_TESTS = '0'
$env:CASHRESCUE_RUN_MONGO_AUTH_TESTS = '0'
npm.cmd test
npm.cmd run build
git diff --check
~~~

Current verified regression: **389 passed, 0 failed, 22 skipped**. The skipped cases are 10 opt-in real Mongo owner tests and 12 real Mongo authentication tests. Ordinary tests use controlled providers/storage and no live Gemini. Production build passed. Older phase counts describe their historical verification, not the current suite.

| Separate recorded exercise | Evidence and limits |
| --- | --- |
| [R3D owner repository](docs/R3D_MONGO_TESTS.md) | 10 live Atlas cases passed using isolated synthetic collections. |
| [R6 Mongo browser E2E](docs/R6_MONGO_BROWSER_E2E.md) | 11 live cases passed: persistence, two-user isolation, logout, CSRF and revisions. Restart recreated Express/Mongoose/runtime within one Node process, not an OS process restart. |
| [R7.1 lifecycle](docs/R7_1_AI_LIFECYCLE.md) | Controlled cancellation/race tests passed. Provider slots remain occupied until work settles. |
| [R7.2 live Gemini](docs/R7_2_LIVE_GEMINI_VERIFICATION.md) | Seven approved calls passed: three extraction formats and English/Hindi explanations/reminders. Synthetic fixtures, no retries or paid activation; not a general OCR benchmark. |

Those live exercises were **not rerun in R8.1**. The seven-call Gemini approval is exhausted. R7.2's temporary harness is excluded from the proposed Git snapshot; retain the sanitized report, and review any future reproducible live runner separately. Historical TLS-failure notes in R4C.3 are not the final R6 outcome.

Opt-in commands exist: `npm.cmd run test:mongo --workspace @cashrescue/server`, `npm.cmd run test:mongo:auth`, `npm.cmd run test:mongo:browser`. They can write synthetic records/indexes and remove their isolated test collections. Read their complete binding/preflight/UUID-cleanup contract and obtain separate authorization before execution. They are not daily startup commands or a way to reproduce the ordinary test count.

## Try the synthetic demo

Start PUBLIC_DEMO using the instructions above. Choose **Try Demo** or open `#overview` for the fictional Copper Kite Stationery ledger. It projects a ₹20,000 shortfall on 17 November 2026. Choose **Explore rescue** to model receiving ₹20,000 on 15 November and compare the resulting ₹0 maximum shortfall with the baseline. Try a smaller amount, edit/reset the fictional ledger, or refresh to discard that tab's changes. The memory account preview demonstrates login and separate workspaces, not Mongo persistence.

For a separately approved local Gemini rehearsal, use the [fictional invoice PDF](output/pdf/synthetic-invoice.pdf). The older [timed walkthrough](docs/DEMO_SCRIPT.md), [judge Q&A](docs/JUDGE_QA.md), [technical plan](docs/PLAN.md) and [schedule](docs/SCHEDULE.md) retain hackathon history; current startup modes are documented above.

## Security and privacy

Local editable modes bind to loopback. Public mode disables private ledger routes, uploads, MongoDB and live Gemini. Each tab keeps its ledger in memory, and the bounded sandbox API computes each request independently. No public ledger is persisted. Use fictional data because the app cannot determine whether a typed name is real. Browser API calls use the same origin, public computations are rate limited, and provider credentials belong only in the local server environment.

## Known limitations

The forecast models end-of-day cash for one business in INR. It does not estimate intraday liquidity or the probability that customers pay early. The bounded solver can miss feasible combinations. Public edits disappear on refresh, and live Gemini can time out or hit quota. The demo does not connect to banks, initiate payments, or send reminders. All reported impact is simulated.

- Owner data is one revisioned ledger document; document growth and concurrent edits are scaling trade-offs.
- Password reset, email ownership verification, MFA, account administration and hosted private accounts are future scope.
- AI budgets are process-local, not a distributed or persistent spending cap. Cancellation does not prove remote compute/billing has stopped.
- Three clean live invoice fixtures do not establish accuracy for handwriting, damaged scans, multilingual or multi-invoice documents; human review remains mandatory.
- Selected Edge/responsive checks are evidence, not complete accessibility/cross-browser certification. Hosted HTTPS/proxy behavior and a full Node-process restart rehearsal remain separate verification.

For this portfolio scope, prioritize a reproducible reviewed snapshot and honest synthetic demonstration over feature expansion. Publication, Git commits/pushes and deployment remain owner-controlled decisions.

## AI and open-source credits

Finovators used OpenAI Codex to assist with planning, implementation, tests, and documentation. Google Gemini powers the local AI features. The forecast and rescue logic are implemented and tested in this repository. Review the event's originality and disclosure rules before submission.

Open-source libraries include React, Vite, Express, Tailwind CSS, Recharts, Zod, Mongoose, Vitest and Lucide. The UI uses Inter and Plus Jakarta Sans through Fontsource. [Google GenAI SDK](https://github.com/googleapis/js-genai) · [Fontsource](https://fontsource.org/)

Finovators used the installed UI UX Pro Max v2.15.0 skill by Next Level Builder to research the Phase 7.5 redesign. The project-specific design system records the decisions adopted for CashRescue AI. The MIT-licensed skill and its companion packages are local design tools. [UI UX Pro Max v2.15.0](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/releases/tag/v2.15.0) · [Upstream MIT license](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/v2.15.0/LICENSE)
