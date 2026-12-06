# R4E: frontend authentication and protected workspace

Implemented and verified on 29 November 2026. This phase adds a browser account
experience to R4D's existing local-only financial APIs. ACCOUNT_MODE remains
off by default. PUBLIC_DEMO, legacy workflows, financial algorithms, revision
contracts, Gemini behavior, deployment configuration, and existing ledgers are
preserved. No server/.env read/change, Atlas connection/write, migration, live
Gemini request, commit, push, or deployment was performed.

## A. Files and dependencies

New client files:

- `client/src/Application.jsx`: capability/session gate, hash auth navigation,
  protected composition and retry states.
- `client/src/auth/session-controller.js`: tab-local session lifecycle,
  abortable identity-bound transport, CSRF, expiry/error handling and tab events.
- `client/src/auth/ApiContext.jsx`: injected workspace API and paused-workspace
  context; legacy API remains the default for existing non-account consumers.
- `client/src/auth/AuthPages.jsx`: login, separate registration, validation
  feedback, password visibility and loading/retry screens.
- `client/src/auth/validation.js`: bounded browser credential validation and
  allowlisted active-user response validation using Zod.

Updated client files: `main.jsx`, `api.js`, `Dashboard.jsx`, `styles.css`, and
`components/LedgerWorkspace.jsx`, `components/AiTools.jsx`, `components/Modal.jsx`.
The dashboard, editors and AI tools consume the injected API. The shell adds
identity/sign-out only for accounts; reset remains unavailable in account mode.
Native top-layer dialogs close before paint while verification hides a workspace
and reopen with the existing draft only after that same session is verified.

Small backend additions:

- `server/src/app.js`: read-only `GET /api/v1/capabilities` returns exactly
  `{ accountMode: boolean }`, under existing local/public restrictions and
  no-store headers. It does not inspect identity, initialize storage or enable a
  mode. Non-account modes still do not mount auth handlers.
- `server/src/routes/account.js`: response `X-Workspace-User` attests the
  principal already established by authentication. An optional matching request
  header is a deny-only precondition checked before ledger composition. A
  mismatch returns `403 WORKSPACE_CHANGED`. It NEVER supplies ownerId or grants
  access: the server still derives ownership only from trusted `req.user.id`.
  Existing clients without the precondition retain their existing contract.

Verification additions: `server/vitest.config.js`,
`server/test/frontend-session.test.js`, `frontend-auth.test.jsx`,
`frontend-auth-http.test.js`, and `serve-account-preview.js`.
This document records the phase gate.

Dependencies: client directly declares the existing Zod dependency. Root adds
`jsdom ^26.1.0` as a development dependency for the workspace-hoisted Vitest
runner. It supports the project's Node 22.12 minimum; jsdom is not bundled into
the client. `package-lock.json` records these changes. No UI library was added.
Earlier uncommitted R2–R4D files in the workspace were preserved.

## B. Frontend architecture

```text
main.jsx -> Application -> GET /api/v1/capabilities (no financial read)
  accountMode=false -> existing Dashboard + unchanged legacy/public transport
  accountMode=true  -> GET /auth/me -> GET /auth/csrf
    401 -> #login / #register (no Dashboard, no private financial request)
    other failure -> hidden workspace + explicit retry
    verified active User -> identity-bound API -> keyed Dashboard tree
      -> existing financial/AI endpoints, revisions and request bodies
      -> backend session + CSRF + trusted req.user -> R2 owner repository
```

Capabilities come only from the same-origin server, not hashes, query strings,
client environment variables or error inference. Malformed/unavailable
capabilities fail closed. The server remains the authorization boundary.

The controller is created per Application instance and exposed through React's
useSyncExternalStore. It holds only the safe identity and CSRF token in memory.
Passwords exist only in form state/request bodies. Neither passwords, CSRF,
session identifiers, identity nor financial data are written to Web Storage.
Cookies remain server-managed and HttpOnly. Requests explicitly use
`credentials: same-origin` and `cache: no-store` in account mode.

## C. Screens and design

- Separate hash routes `#login` and `#register`. Anonymous private hashes resolve
  safely to login; authenticated auth hashes resolve to overview. Existing
  workspace hashes and browser navigation are retained; no redirect URL input.
- Navy brand panel, light form surfaces, restrained emerald actions, existing
  Plus Jakarta Sans/Inter fonts, Lucide icons and shared Button primitive follow
  `design-system/cashrescue-ai/MASTER.md` and the installed UI UX Pro Max skill.
- Labeled email/password fields, password-manager autocomplete/paste support,
  accessible show/hide control, confirmation on registration, inline linked
  errors and focusable error summary. Pending forms prevent duplicate submits.
- Responsive auth layouts, empty private ledger, verified identity/sign-out,
  session checking, outage retry and unconfirmed-logout retry states.
- Registration is never treated as authentication. Generic success guidance
  explicitly does not confirm account creation or email verification.

## D. Sessions, CSRF and financial requests

Each form submission obtains a fresh session-bound CSRF token first. A stale
anonymous CSRF session can retry the safe GET once. A successful login uses the
rotated token returned by the backend and verifies `/me` again before mounting
the dashboard. Every private mutation, multipart upload and AI request goes
through the same scoped transport; existing revision headers/bodies are retained.

| Status | Browser behavior |
| --- | --- |
| 401 on private data | Revoke the client scope, abort requests, remove the entire private tree and navigate to login. Login failures keep generic credential feedback. |
| 403 CSRF_INVALID | Discard the old scope, verify identity/CSRF again and load a fresh tree. Never replay the original operation. |
| 403 WORKSPACE_CHANGED | Discard the old scope and require sign-in. Never switch the cached workspace to another account automatically. |
| Other 403 | Display forbidden guidance without treating it as a new login or bypassing origin checks. |
| 409 STALE_LEDGER | Existing editor/simulator handling reloads the ledger and asks for review; no automatic mutation retry. |
| 429 | Helpful rate-limit feedback, including bounded Retry-After where supplied. No automatic replay. |
| 503 and gateway outages | Helpful temporary-unavailability feedback. Failed bootstrap/reverification keeps private UI hidden; no memory/singleton fallback. |

Logout immediately revokes the client transport and unmounts the full private
tree, clearing financial state, drafts, analysis, scenarios, extraction and
reminders. Only server-confirmed logout or an already-invalid session is shown
as signed out. If revocation cannot be confirmed, the UI stays hidden and offers
retry, without falsely claiming server-side logout.

Every private request is connected to the scope AbortController and any caller
signal. The scope/epoch and aborted state are checked after fetch AND after JSON
parsing. Thus even a late response from a non-cancellable mock cannot restore an
old workspace. The principal request precondition and response attestation also
guard the shared-cookie account-switch race across tabs. They never select a
server owner and do not replace session authorization.

BroadcastChannel messages contain only lifecycle event types, no identity,
credentials, financial content or tokens. Other tabs hide immediately when
logout starts. Focus, visibility and bfcache restore perform session recovery.
If BroadcastChannel is unsupported/blocked, focus and request checks remain.

Initial bootstrap (including a page refresh) still gates all private rendering
and requests behind identity AND CSRF verification. Ordinary focus/visibility
recovery instead keeps the last verified workspace visible but inert, with a
small session-verification status. Its private transport is paused and pending
requests are cancelled. Concurrent focus, visibility and bfcache events cannot
start overlapping checks because only authenticated/suspended scopes can enter
the rechecking phase.

An unchanged verified identity AND CSRF token resume the same settled workspace
tree and API instance, preserving financial state, unsaved drafts and file
selections. Native dialogs remain open with their own inert content guard:
modal top-layer elements escape ancestor inertness. Revoking the workspace
unmounts and closes them. Changed identity/token and cross-tab account changes
discard private state and require sign-in; expiry/rejection does the same.
Verification outages discard private state and show the retry screen. A slow
check never unlocks the cached workspace optimistically. If a private request
was interrupted, the existing full bootstrap still obtains a fresh server
snapshot; this exceptional path discards drafts because a cancelled mutation
may already have reached the server. Financial mutations are never replayed.

## E. Verified results

Final full suite: **351 passed, 0 failed, 22 skipped** across 24 passing files
and two intentionally skipped live-service files. This adds 50 passing tests
to the verified R4D baseline of 301:

- 30 controller/transport/validation cases: bootstrap ordering, modes, generic
  registration, login CSRF rotation, revision preservation, aborts/late JSON,
  401/403/409/429/503, logout failures, account switches, cross-tab locking,
  blocked messaging and obsolete bootstrap results.
- 17 React DOM cases: forms, accessibility, pending/generic errors, protected
  routes, StrictMode, registration/login, state cleanup, focus/visibility/
  bfcache recovery, same-session draft retention, interrupted mutations,
  storage outage and native dialog lifecycle (dialog methods doubled in jsdom).
- Three real Express HTTP cases with complete synthetic storage: minimal
  capability, verified principal/precondition guard, and controller-to-real-auth
  registration/login/revisioned partial-payment invoice/logout flow.

Commands executed from `server/`, with both live opt-ins set to `0`:

```powershell
$env:CASHRESCUE_RUN_MONGO_TESTS='0'
$env:CASHRESCUE_RUN_MONGO_AUTH_TESTS='0'
node ../node_modules/vitest/vitest.mjs run --cache=false --reporter=dot
```

Root `npm run build`: **passed** (Vite production build). The 22 skipped cases
are ten R3D Mongo repository and twelve R4C.3 Atlas auth tests. They were not
executed or re-certified in R4E.

Browser checks used the memory-only preview below: registration/field feedback,
generic wrong-password error, login, empty account ledger, invoice save with
₹1,250 total / ₹250 received / ₹1,000 outstanding, refresh/session restoration,
cross-tab logout and second-owner empty ledger. Login/registration layout was
inspected at desktop 1440×900, tablet 768×1024 and mobile 390×844; no horizontal
overflow was observed at the checked sizes. The public sandbox loaded, ran its
rescue scenario and reset selection on refresh; legacy demo loaded its original
seeded forecast and recommendation. No account UI appeared in either mode.

## F. Limitations and next safe scope

- Browser verification used synthetic in-memory persistence. No real Atlas or
  live Gemini end-to-end browser claim is made. Existing default tests use
  storage doubles, not live databases.
- Server timestamps remain authoritative for 30-minute idle/eight-hour absolute
  expiry. UI reacts to server rejection and focus/restore checks; it does not
  run a heartbeat that silently extends sessions. An untouched foreground page
  does not proactively discover server-side expiry until an event/request.
- Immediate cross-tab notices require BroadcastChannel; without it, focus and
  the principal/CSRF preconditions detect changes. Concurrent requests already
  authorized on the server cannot be undone by aborting their browser fetch.
  A cancelled write may have completed: reload and review, never auto-replay.
- Email verification, password reset, MFA, account management and hosted account
  deployment remain separate, unimplemented scope. No public account mode was
  enabled. No broad accessibility conformance/cross-browser certification is
  claimed from DOM tests and the checked browser sizes.
- PUBLIC_DEMO and non-account financial request payloads/options are unchanged;
  there is an additional read-only capability bootstrap request.
- Next candidate phase, after owner approval: a tightly scoped local account
  browser E2E rehearsal against fully isolated storage, including upload/AI
  outage paths and session revocation. Any Atlas writes still require explicit
  separate approval and all five runtime collection bindings/safety guards.

## G. Exact local browser verification without Atlas

From the project root in a terminal:

```powershell
Set-Location E:\cashrescue-ai
npm run build
node server/test/serve-account-preview.js account 3005
```

Open `http://127.0.0.1:3005/#login`. This test-only entry point never imports
dotenv or starts the Mongo runtime. It binds only loopback, uses memory sessions,
synthetic user/ledger repositories, in-memory test throttles, the existing auth
handlers and real Argon2 hashing. It has no live Gemini provider. All data is
discarded when stopped. It is not a production storage implementation.

1. Use Create an account with `fictional-a@example.test` and a fictional
   15–128-character passphrase. Confirm the generic guidance and separate login.
2. Try a wrong password, then sign in correctly. Confirm email/private badge,
   empty workspace, and no Reset demo in account mode.
3. Add a fictional invoice, e.g. total ₹1,250 and received ₹250. Confirm ₹1,000
   outstanding. Refresh and confirm the signed-in workspace is restored.
4. Open the same URL in a second tab. Sign out there. Confirm both tabs hide
   private state and return to login. Back/refresh must not recover the ledger
   without a verified session.
5. Register/sign in as a second fictional user. Confirm an empty ledger; the
   first user's invoice must not appear. Returning to the first account restores
   only its own ledger. Test invoice drafts across ordinary tab/file-picker
   focus changes; an unchanged settled session can resume the draft.
6. Use browser responsive tools at 390 px, 768 px and desktop widths. Check
   labels, keyboard focus, visibility toggle, inline errors and sign out.
7. Stop the preview with Ctrl+C. Its data is memory-only and will be gone.

Optional non-account previews, each in a separate terminal:

```powershell
node server/test/serve-account-preview.js public-demo 3006
node server/test/serve-account-preview.js demo 3007
```

Open the corresponding local port. Confirm no login gate or sign-out controls,
the existing seeded forecast/sandbox operations, and demo reset. Stop each
preview with Ctrl+C. Do not substitute normal account startup for this safe
preview: normal startup intentionally connects to its configured persistence.

The three previews used during this phase were stopped. Follow-up TCP checks
confirmed ports 3005, 3006 and 3007 were no longer listening. No persistent test
resources or Atlas collections were created, so no database cleanup was needed.

## Interview explanation in Hinglish

Browser pe dashboard dikhana authentication ka proof nahi hai. Pehle server ka
mode signal, phir `/auth/me` se verified identity milti hai; uske baad hi private
API calls start hoti hain. Owner server ke `req.user.id` se aata hai.

Session ID HttpOnly cookie mein rehti hai, JavaScript storage mein nahi. CSRF
token memory mein hota hai aur login ke baad naya token use hota hai. Dono alag
controls hain: cookie session identify karti hai; CSRF token mutation ko usi
browser session se bind karta hai.

Har account workspace ka apna cancellable API scope hai. Logout/account change
par purana scope revoke aur React tree unmount hota hai, isliye purane user ka
late response naye dashboard mein nahi aa sakta. Same-session focus check mein
draft visible lekin temporarily locked rehta hai; identity change par poora draft clear hota
hai. Optional identity header sirf mismatch reject karta hai, owner choose nahi.

Abort ka matlab server transaction rollback nahi hota. Isliye uncertain payment
edit ko automatically repeat nahi karte; fresh ledger/revision dekh kar owner
dobara decision leta hai. Registration ka generic message email existence leak
hone se bachata hai; UI usse verified account creation ka claim nahi banata.
