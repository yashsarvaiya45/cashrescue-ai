# R4D: authenticated owner-bound financial HTTP

Implemented on 29 November 2026. Account mode now exposes private financial and
AI endpoints behind the existing session/CSRF boundary. It remains explicitly
opt-in, loopback-only, and incompatible with PUBLIC_DEMO. `server/.env` was not
read or changed for this phase. No Atlas connection/write or live Gemini call
was made. No frontend, deployment, financial algorithm, or singleton migration
change was made, and no dependency was added.

## Identity and request flow

```text
/api/v1/auth/* -> R4C auth handlers (registration/login remain CSRF-protected)

/api/v1 private API
  -> existing loopback/host/origin/forwarding-header checks
  -> shared R4C request budget, Mongo session, revocation and lifetime checks
  -> active User reload + authVersion check -> frozen trusted req.user DTO
  -> require authenticated user
  -> session-bound CSRF for unsafe methods
  -> await session save (fail closed before financial/provider processing)
  -> createLedgerServiceForUser(req.user.id)
  -> new R2 repository with captured ownerId -> new account ledger service/cache
  -> existing ledger, analysis and AI handlers
```

The User UUID is validated again at internal composition. Request body, query,
headers, cookies, business IDs and record IDs cannot select an owner. Credential
bodies and existing financial bodies remain strict Zod schemas. Account startup
does not construct a singleton ledger repository or memory fallback.

R4C's common security middleware is reused by auth and private routes. Auth
endpoints still support anonymous CSRF bootstrap/registration/login; private
routes require verified identity before CSRF/body parsing. Cookies, SID rotation,
idle/absolute lifetimes, status/version rejection, tombstones, throttling and
password hashing retain their existing policy. Origin/security failures can
reject early with 403; ordinary missing/expired authentication returns 401.
Health endpoints remain available without a session as before.

## Persistence, readiness and caches

The runtime retains its validated R4C.2 model/collection bindings and shares the
existing Mongoose connection. Its owner-index readiness promise is awaited once
at startup and reused through a runtime-local guarded model view. Login still
initializes an empty owned ledger idempotently. Private reads never initialize
or reset a missing workspace.

Every private request constructs a new owner repository and ledger service;
financial caches are never shared between requests or owners. The R2 repository
implementation is unchanged. Its owner filter, full-ledger validation, mandatory
revision, business identity and atomic compare-and-set remain in force.

The account service translates missing/out-of-scope workspace errors to the same
404 and sanitizes unexpected persistence failures to 503. It preserves stale
revision conflicts. Simulation additionally checks invoice IDs against the
owner's invoices and returns the same 404 for foreign/nonexistent IDs. The
existing solver still validates eligibility, duplicates, amounts and arithmetic.
The extra scoped invoice read is followed by the existing revision-checked
simulation read, so an intervening ledger change cannot silently alter a plan.

## Endpoint contract

All endpoints below require a verified session in account mode. Every POST,
PUT, PATCH and DELETE requires exact ACCOUNT_ORIGIN and X-CSRF-Token before
body parsing, upload processing, or provider calls.

| Endpoint | Revision and behavior |
| --- | --- |
| `GET /api/v1/settings` | Own business and revision. |
| `PUT /api/v1/settings` | Required `X-Ledger-Revision`; existing settings validation. |
| `GET /api/v1/invoices`, `GET /api/v1/expenses` | Own records only. |
| `POST /api/v1/invoices`, `POST /api/v1/expenses` | Required revision header; server-generated record/business identity. |
| `PATCH /api/v1/invoices/:id`, `PATCH /api/v1/expenses/:id` | Required revision header; only an owned record can be updated. Partial receipts retain integer-paise validation. |
| `DELETE /api/v1/invoices/:id`, `DELETE /api/v1/expenses/:id` | Required revision header; foreign and missing IDs are indistinguishable. |
| `GET /api/v1/analysis` | Owner-only inputs and a fresh request-local forecast/solver cache; `mode: account`. |
| `POST /api/v1/analysis/simulate` | Required body `revision`; existing actions validation and unchanged deterministic engine. |
| `GET /api/v1/ai/status` | Private provider availability. |
| `POST /api/v1/invoices/extract` | Auth/CSRF before multipart; unsaved draft only, no ledger write. |
| `POST /api/v1/ai/explanation` | Required body revision; scoped facts and unchanged provider/template behavior. |
| `POST /api/v1/invoices/:id/reminder-draft` | Required body revision; foreign/missing invoice returns 404 before provider invocation. |
| `POST /api/v1/demo/reset` | 403 RESET_DISABLED after auth/CSRF. |
| `/api/v1/sandbox` | 403 SANDBOX_DISABLED after applicable security checks. Public sandbox is a separate mode. |

Normal request errors retain the existing format: 400 malformed inputs/missing
revisions, 401 missing/expired/revoked identity, 403 forbidden operations or
security checks, 404 unavailable/non-owned resources, 409 stale revisions or
duplicate invoice numbers, and 503 required storage failure. Existing financial
422 and provider-specific failures remain available. Invalid/stale revision
checks can precede record lookup; they never query a foreign owner to distinguish
an existing record from a nonexistent one.

Private Gemini configuration now reaches the existing adapter when account mode
is explicitly enabled. Public mode still ignores provider credentials. The AI
router is mounted once with a request service resolver, preserving its shared
process budget and concurrent-upload bound. Provider absence still gives text
templates and manual-entry guidance; extraction never saves without a separate
validated financial mutation.

## Files changed

New application files: `server/src/ledger/account-service.js` and
`server/src/routes/account.js`.

Updated application files: `server/src/app.js`, `server/src/index.js`,
`server/src/config/env.js`, `server/src/auth/session-auth.js`,
`server/src/auth/runtime.js`, `server/src/auth/storage-bindings.js`, and
`server/src/routes/{ledger,analysis,ai}.js`. Only the account-mode comment in
`server/.env.example` changed; the real local environment file was untouched.

New tests: `server/test/account-financial.integration.test.js` and
`server/test/helpers/account-fixture.js`. Updated auth/startup/binding tests and
the existing auth/storage doubles. The optional live auth suite's case L now
expects financial authentication and disabled account reset; that updated live
case was not run in this phase. Phase notes were linked from R4C documentation.

## Verified results

**301 tests passed; zero failed; 22 live-service tests skipped** (21 passing
files, two skipped). The production Vite build passed. Both Mongo opt-in flags
were explicitly set to 0 for regression runs. The 22 skips comprise 10 live
owner-repository cases and 12 live auth cases. No live DB/provider work occurred.

Sixteen new mocked HTTP cases exercise both owners' CRUD and partial payments,
cross-user invoice/expense errors in both directions, owner forecasts and rescue
simulations even with identical revision values, fresh per-request service
identity, one shared index-readiness barrier, forged identifiers, all revision
boundaries and concurrent writes, endpoint-wide missing sessions and CSRF,
expired/disabled/version rejection, session/save/user/revocation/limiter/ledger
failures, failed ledger writes, absent workspace handling, owner-bound Gemini
facts/reminders, unsaved extraction, provider limits/templates, and public-mode
isolation. The real auth runtime, R2 repository, service, and routers run against
metadata-aware in-memory storage; external Gemini is mocked.

## Remaining verification and frontend requirements

This is not a production-readiness claim. Real financial HTTP/Atlas integration
and a live Gemini round trip were not exercised in R4D. The previous authorized
12/12 live auth result predates this route extension. The existing single-document
ledger-size constraints, process-wide AI budget/fairness, HTTPS hosting/proxy
review, email verification and recovery remain separate work.

Next frontend phase needs registration/login forms, CSRF bootstrap and token
replacement after login, `/auth/me` loading, protected workspace navigation,
logout, and clear 401/session-expired handling. Send X-CSRF-Token for every unsafe
request, including multipart uploads and AI; retain revision headers/bodies and
409 refresh guidance. Keep session cookies HttpOnly and hold user/CSRF state in
memory. Clear financial state and cancel pending requests on logout/account
changes so a second user cannot see the previous user's cached workspace. The
public sandbox must keep its independent existing startup/editing path. No such
frontend implementation was performed in R4D.

Hinglish: browser ownerId bhej kar workspace choose nahi kar sakta. Session se
verified User UUID milta hai, aur usi se R2 owner filter banta hai. Har request
ka financial service/cache naya hai; sirf connection aur index readiness share
hoti hai. Revision purana ho to 409, aur foreign record ho to missing record
jaisa 404 milta hai. CSRF aur session save successful hone ke baad hi upload,
financial mutation ya Gemini call tak request pahunchti hai.
