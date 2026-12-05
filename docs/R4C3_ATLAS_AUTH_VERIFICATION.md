# R4C.3: isolated Atlas authentication verification

A subsequent authorized run passed **12/12 live auth cases**, including cleanup;
a separate read-only query confirmed zero matching temporary collections remained.
The original failed attempt below is retained as history. R4D subsequently
extends financial HTTP authorization and updates case L; no live suite was rerun
as part of R4D. See [the R4D verification scope](R4D_AUTHENTICATED_FINANCIAL_API.md).

Status on 29 November 2026: **live verification blocked at connection preflight**.
The opt-in harness is implemented, but no live authentication case has passed
yet. Production authentication code and configuration were not changed.

## Commands and opt-in

From the repository root: `npm run test:mongo:auth`.
The server workspace exposes the same command. Its runner selects only
`test/auth.mongo.integration.test.js`, enables
`CASHRESCUE_RUN_MONGO_AUTH_TESTS=1` in the child, disables R3D's opt-in, suppresses
driver/debug logs, disables Vitest cache, and bails after the first failing case.
Normal tests leave both live suites skipped and do not load `.env`.

The live harness reads only the URI it needs from `server/.env` using Node's env
parser. It refuses a conflicting inherited URI, a different account/database,
insecure TLS configuration, unexpected host domains, or enabled debug logging.
No URI, address, password, session cookie, CSRF token, hash, or secret is logged.
The session secret/password and all account emails are synthetic and run-local.

## Isolation and cleanup design

All five names share one random 32-hex run identifier:

| Resource | Generated name |
| --- | --- |
| Users | `cashrescue_test_r4c_<run-id>_users` |
| Sessions | `cashrescue_test_r4c_<run-id>_sessions` |
| Revocations | `cashrescue_test_r4c_<run-id>_revocations` |
| Throttles | `cashrescue_test_r4c_<run-id>_rate_limits` |
| Ledgers | `cashrescue_test_r4c_<run-id>_ledgers` |

The harness never invokes `src/index.js` or default account startup. It obtains
real User/ledger schemas from a disconnected template connection, compiles only
uniquely named injected models on the live connection with automatic creation
disabled, and runs R4C.2 metadata preflight before any write. It verifies
`cashrescue_ai`, `cashrescue_app`, certificate/hostname verification, a ping, and
only `readWrite@cashrescue_ai` permissions before creating test resources.

All five names must be absent before the first creation. Each creation is
rechecked for collisions and uses a validator with an unlogged random ownership
marker. The returned collection UUID and exact validator are retained. Startup
indexes, session adapters, revocations, limiter and provisioning then use only
the complete injected binding set. Connection reconstructions retain the same
names and synthetic session secret, reverify UUID/marker ownership, and rebuild
the runtime. A command monitor audits only generated namespaces and narrowly
filtered collection metadata; this audit supplements the binding guards rather
than acting as a pre-send firewall.

Cleanup stops HTTP servers, verifies every created collection's name, UUID and
validator, and inspects every remaining record for synthetic run ownership.
It uses exact `deleteOne` predicates, verifies collections are empty, then drops
only those exact owned collections and checks absence. TTL removal of an
already expired record is tolerated only after confirming its absence. There
is no `dropDatabase` or broad record-deletion call. Ownership mismatch refuses
cleanup. Failure logs identify pending generated names, and clients are closed
in a finalizer. The harness does not claim it can clean resources after a
process kill or loss of the in-memory ownership proofs.

## Live cases implemented

| Case | Intended verification | Result in this run |
| --- | --- | --- |
| A | Synthetic registration persisted | Skipped |
| B | Normalized duplicate email rejected by real unique index | Skipped |
| C | Argon2id stored; plaintext/hash excluded from ordinary reads/DTOs | Skipped |
| D | Authenticated cookie works after MongoClient reconnect | Skipped |
| E | Login rotates SID and CSRF token, old cookie rejected | Skipped |
| F | Persisted logout tombstone rejects an explicitly restored stale test session | Skipped |
| G | Disabled account and authVersion invalidation | Skipped |
| H | Idle/absolute expiration despite a future native TTL expiry | Skipped |
| I | Real throttle counter and rejection persist across reconnect | Skipped |
| J | Concurrent registration/login uniqueness and independent sessions/owners | Skipped |
| K | Simulated session, user, throttle and save failures return sanitized 503 | Skipped |
| L | Public demo performs no auth DB operations; financial HTTP denied | Skipped |

## Verified results and blocker

The live command attempted one standard Mongoose connection with verified TLS
and a five-second selection timeout. It failed before permission/ping checks,
namespace-absence checks, collection creation, runtime initialization, or index
operations. Vitest reported **one failed suite, zero passed/failed test cases,
and 12 skipped cases**. The first top-level sanitized category was
`network_or_timeout`. The sanitizer now also recognizes nested Mongo topology
TLS/DNS/socket causes without printing provider details.

Separate read-only diagnostics confirmed Node DNS lookup succeeded for all
three configured non-SRV seeds. All three certificate-verified TLS probes failed
with `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR`. No endpoint names or addresses were
printed. This establishes a TLS handshake blocker, not a proven password,
permission, allowlist, certificate-chain, or authentication defect. Those causes
must not be inferred from this alert alone.

The URI's intended database/account and secure options were checked locally;
live selected database, authenticated roles, ping, indexes, persistence and
revocation remain unverified in R4C.3. The failed run created zero collections,
indexes, or records and reached no application collection operations. Its single
Mongoose connection was closed. No destructive cleanup was necessary; server
namespace absence was not verified because connection preflight never passed.

Credential-free regression: **285 passed, zero failed, 22 skipped** (20 passing
files, two skipped). Skips are 10 R3D live repository cases and 12 new live auth
cases. Nine new safety-helper tests cover collision detection, preflight
refusal, UUID/validator mismatch, record ownership refusal, exact cleanup,
namespace audit and sanitized nested errors. Production Vite build passed.

## Files changed and next action

Added `server/test/auth.mongo.integration.test.js`,
`server/test/helpers/auth-atlas-harness.js`,
`server/test/helpers/auth-atlas-safety.js`,
`server/test/auth-atlas-safety.test.js`, and
`server/test/run-mongo-auth-tests.js`. Updated root/server package scripts and
phase documentation. No dependency or production authentication change was
made. `server/.env`, Atlas accounts/access rules, existing business data and
financial routes were untouched.

Next, inspect cluster health, the existing current-client IP access-list entry,
and local firewall/proxy behavior without weakening TLS or broadening public
access. MongoDB's [connection troubleshooting guide](https://www.mongodb.com/docs/atlas/troubleshoot-connection/)
describes these checks. No particular root cause is confirmed. Restore a
successful read-only TLS/Mongoose ping first, then rerun the explicit live
command. R4D remains gated on completed live authentication verification.

Hinglish: DNS se server ka address mil gaya, lekin TLS handshake complete nahi
hua. Isliye password verify, ping aur authentication tests tak request nahi
pahunchi. Is run mein koi test collection nahi bani. Unique index, persistent
session aur logout revocation ko abhi live-pass claim nahi kar sakte.
