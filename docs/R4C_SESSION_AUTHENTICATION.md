# R4C: local secure session authentication

[R4D](R4D_AUTHENTICATED_FINANCIAL_API.md) now connects verified local account
sessions to owner-bound financial and AI APIs. Auth policy and public-demo
behavior are preserved; the earlier auth-only boundary below is historical.

R4C.2 adds complete internal storage bindings and updates the verification
baseline to 276 passing tests. See [the binding contract and live-test safety
requirements](R4C2_AUTH_STORAGE_BINDINGS.md). The results below describe R4C.

Implemented and checked on 29 November 2026. This phase supersedes R4B's
intentional account-runtime startup refusal. Account mode remains off by default
and local-only. It exposes authentication and health, not private financial APIs.
No real Atlas connection, record, collection, or index was accessed in this phase.
No separate R4A findings file was present; the approved R4C requirements and R4B
identity documentation supplied the architecture constraints.

## Files and dependencies

New application modules:

- `server/src/auth/session-auth.js`: HTTP authentication, trusted identity,
  session lifecycle, CSRF, and origin checks.
- `server/src/auth/security.js`: guarded session store, bounded hash work,
  persistent throttles, and safe errors.
- `server/src/auth/runtime.js`: explicit Mongo-backed account storage readiness
  and idempotent owner-ledger provisioning.

Updated `auth/user-repository.js` adds a hash-free internal identity/version query.
`config/env.js`, `app.js`, and `index.js` validate and wire account mode without
constructing the legacy singleton service or Gemini provider in that mode.
Only placeholders in `server/.env.example` changed; `server/.env` did not.

Added direct dependencies: `express-session` 1.19.0, `connect-mongo` 6.0.0,
`csrf-sync` 4.2.1, and `rate-limiter-flexible` 11.6.1. The server package manifest
and root lockfile record them. Existing R4B Argon2id/password code is reused.

Tests: new `auth.integration.test.js`, `auth-storage.test.js`, and
`helpers/auth-fixture.js`; expanded `account-mode.test.js`,
`account-startup.test.js`, and `identity.test.js`. Financial algorithms, HTTP
financial routers, the R2 repository, and frontend code were not changed.

## Request and identity flow

```text
Loopback browser -> existing local-only request checks
                -> exact Origin check for auth mutations
                -> Mongo-backed IP request budget
                -> signed HttpOnly session cookie -> Mongo session document
                -> revocation + expiry + User status/authVersion checks
                -> trusted req.user -> session-bound CSRF -> auth handler

Successful login -> R4B password verification -> R2 initialize(User UUID)
                 -> revoke old SID -> regenerate SID -> save -> response

Other account-mode /api paths -> PRIVATE_ACCESS_DISABLED (403)
PUBLIC_DEMO -> existing synthetic sandbox, no auth runtime or Mongo connection
```

| Endpoint | Contract |
| --- | --- |
| `GET /api/v1/auth/csrf` | Establish a short pre-login session and return its token. |
| `POST /api/v1/auth/register` | Validate email/password and hash. New and duplicate emails both receive `200` and the same sign-in guidance. Does not log in or provision a ledger. |
| `POST /api/v1/auth/login` | Verify password, provision the UUID-owned empty ledger idempotently, rotate session and CSRF, and return a safe User DTO plus fresh token. |
| `POST /api/v1/auth/logout` | Persist SID revocation, destroy that session, and clear the cookie. Success is `204`; storage failure is `503`, not false success. |
| `GET /api/v1/auth/me` | Return the verified current user, or `401`. No password hash or authVersion is returned. |

Mutations require the exact configured `Origin` and `X-CSRF-Token` obtained from
`/csrf` (use the new token after login). No CORS permission is added. Existing
host, cross-site, and forwarding-header restrictions remain in force; proxy
headers cannot establish user identity or a trustworthy client IP.

## Sessions, revocation, and failures

- Cookie: host-only (no Domain), HttpOnly, Path `/`, SameSite=Lax. HTTP loopback
  development uses `cashrescue.sid.dev`; HTTPS uses Secure and
  `__Host-cashrescue.sid`. An HTTPS account origin refuses HTTP auth requests.
- Pre-login sessions expire after five minutes. Authenticated sessions expire
  after 30 minutes idle or eight hours total, whichever comes first. Middleware
  enforces timestamps even if Mongo's asynchronous TTL cleanup has not run.
- The middleware reloads the User by the session UUID on every auth request.
  Disabled/deleted users and authVersion mismatches are rejected. Body, query,
  and headers never supply the ledger owner ID.
- Mongo-backed tombstones prevent in-flight stale saves from restoring a
  logged-out or rotated session. They last at least the maximum possible old
  session lifetime. Save attempts check revocation, and future reads recheck it.
- Session and revocation document IDs and rate-limit identifiers are HMAC hashes
  using the server secret. Sessions contain identifiers/timestamps/CSRF state,
  not passwords, password hashes, or financial snapshots.
- Explicit saves complete before successful auth responses. Driver failures are
  sanitized; storage/rate-limit outages return `503` with no memory fallback.
  Missing, incorrect, and disabled-user credentials share one `401` response.
- Both registration and login consume persistent budgets: 30 attempts per IP
  per 15 minutes and 10 per normalized email per 15 minutes. All auth requests
  also share an IP budget of 120/minute. Rejections return `429`/Retry-After.
  At most two password operations run concurrently per runtime, with excess
  work rejected rather than queued. These are initial policy values, not
  benchmarked capacity claims.

## Startup requirements and database effects

Before a future explicitly approved local account-mode run, supply:

- `ACCOUNT_MODE=true`, `PUBLIC_DEMO=false`, and a loopback `HOST`.
- An exact loopback `ACCOUNT_ORIGIN`, including port, with no path or trailing
  slash. Vite development uses `http://127.0.0.1:5174`; a built local app normally
  uses `http://127.0.0.1:3001`. Use the same hostname consistently in the browser.
- A random server-only `SESSION_SECRET` with at least 32 random bytes (43
  base64url characters), maximum 256 characters, without whitespace. Length
  validation cannot prove entropy. Keep this secret stable across instances;
  replacing it invalidates existing cookies and keyed storage identifiers.
- A Mongo URI explicitly selecting `cashrescue_ai`. Remote Mongo storage requires
  TLS with certificate and hostname verification. Insecure URI bypass flags and
  `NODE_TLS_REJECT_UNAUTHORIZED=0` are rejected. Non-SRV seed lists are supported.
- `NODE_ENV=production` requires an HTTPS account origin. This is a validation
  safeguard, not authorization or support for hosting private account access.

Readiness reuses Mongoose's existing MongoClient. It explicitly ensures the
unique User email and R2 owner indexes, plus TTL indexes for `auth_sessions`
(`expires`), `auth_session_revocations` (`expiresAt`), and `auth_rate_limits`
(`expire`), and a unique throttle `key` index. A failure prevents HTTP startup.
No index synchronization/drop, singleton migration, or seed/reset is performed.
Login's R2 initialize operation uses only the authenticated UUID owner filter.
These future startup/provisioning writes were **not executed against Atlas**.

## Verification and remaining limits

Full credential-free Vitest run: **248 passed, 10 live Atlas cases skipped**
(17 test files passed, one skipped). Production Vite build passed. The full test
run explicitly set the child-process live-test opt-in to `0`. No `.env` loading,
real DB connection, or Atlas write was needed for these results.

Coverage includes registration/duplicates, real Argon2id verification, generic
failures, CSRF/session binding, origins, SID/token rotation, cookie policy,
logout replay/delayed-save rejection, save/deletion outages, idle and absolute
expiry, pre-login expiry, disabled users/authVersion, shared rate budgets,
bounded hash work, storage readiness, public-demo isolation, and denial of all
financial HTTP methods in account mode. Real connect-mongo and limiter adapters
run against a controlled MongoClient-shaped double; that proves wiring and
failure behavior, not real MongoDB persistence/index races.

No live auth collection/unique-index/session-reconnect/concurrency tests or
actual HTTPS browser-cookie round trip were performed. The existing listener
is HTTP and deliberately does not trust forwarding headers; enabling HTTPS
hosting/proxy support requires a separate reviewed phase. The current dashboard
still expects financial endpoints and is not an account UI. Email ownership
verification, password recovery, password changes, user-management screens,
distributed hash capacity, and deployment operations remain deferred. Separate
User/ledger/session writes are idempotently recoverable, not one transaction;
a failed response may follow successful User creation or ledger initialization.
Generic errors/dummy verification do not guarantee identical timing.

Recommended R4D: first add internal isolated collection bindings and, with
separate approval, run synthetic real-Mongo authentication/session/index/expiry/
revocation/limiter integration tests with ownership-checked cleanup. Keep private
financial HTTP and public signup disabled. Approve frontend auth and owner-bound
financial HTTP authorization as subsequent gates.

## Interview explanation (Hinglish)

Cookie mein password ya ledger nahi hota: sirf signed random session ID hota
hai. Server MongoDB se session aur User check karke `req.user` banata hai. Isi
verified User UUID se ledger owner decide hota hai; browser ka ownerId trusted
nahi hota. Login par naya SID purane fixed SID ko useless banata hai. CSRF token
browser ke automatically bheje cookie ke saath user-intended mutation prove
karne mein madad karta hai; Origin check ek extra boundary hai. TTL safai
background mein hoti hai, isliye expiry aur logout ko middleware/tombstones se
turant enforce karte hain. Database down ho to auth `503` deta hai, insecure
memory mode mein switch nahi karta.
