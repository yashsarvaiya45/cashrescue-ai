# R4C.2: complete internal authentication storage bindings

The later [R4C.3 opt-in live verification](R4C3_ATLAS_AUTH_VERIFICATION.md)
adds the isolated harness. Its first live run stopped at a TLS connection
blocker before creating any server resource; real auth verification is pending.

Implemented on 29 November 2026. No Atlas connection, MongoDB command, test
collection creation, migration, or live write was performed. Local `.env` and
all existing authentication policy, financial algorithms, routes, and demo
behavior remain unchanged. No dependencies were added.

## Internal contract

`createAccountRuntime({ connection, settings, bindings? })` accepts one optional
internal object with exactly five required entries:

| Binding | Type | Unchanged default | Required injected name |
| --- | --- | --- | --- |
| `userModel` | Mongoose User model | `users` | `<prefix>_users` |
| `sessions` | Native Mongo collection handle | `auth_sessions` | `<prefix>_sessions` |
| `revocations` | Native Mongo collection handle | `auth_session_revocations` | `<prefix>_revocations` |
| `rateLimits` | Native Mongo collection handle | `auth_rate_limits` | `<prefix>_rate_limits` |
| `ownerLedgerModel` | Mongoose owner-ledger model | `cashrescueledgers` | `<prefix>_ledgers` |

The prefix must be `cashrescue_test_r4c_` plus 32 lowercase hexadecimal
characters, generated independently for each live test run. All five bindings
must share that prefix and have distinct role-specific names. Supplying no
`bindings` uses the original defaults. Empty, null, partial, extra-key, mixed-run,
or default/test mixed overrides fail before any index operation.

Use the existing schemas, cloned from models compiled on a disconnected
template connection, and unique test model names on the intended connection.
Both models must retain `autoCreate=false` and `autoIndex=false`. Do not compile
test models under production model-cache names. Merely obtaining
`connection.db.collection(name)` creates a handle; it does not create a server
collection.

## Validation and operation routing

`prepareAuthStorage({ connection, bindings })` performs a read-only metadata
preflight. It returns a runtime-local frozen plan, including its `names` and
`assertBindings()` function. Calling this preflight does not create indexes or
records. The account runtime calls it before its existing readiness barrier.

Validation checks the selected `cashrescue_ai` database, exact Mongoose
connection, MongoClient identity, model collection wrapper, native namespace,
required adapter methods, automatic-creation flags, and declared unique email
and partial unique owner indexes. All five resources are checked before the
first index call. A cached default model that points to a test collection is
rejected rather than silently reused.

The plan wraps model operations and the native collection methods used by the
adapters with identity rechecks. Native session/revocation/limiter writes cannot
switch to another selected namespace. The store and limiter receive restricted
client views that return only their captured collection in the captured
database. Those views delegate to handles owned by the existing MongoClient;
they do not open or own another connection. They expose no broad deletion,
rename, or drop methods. Close the owning Mongoose connection during cleanup,
not the session store's restricted client view.

Mongoose may refresh a model's native collection handle on automatic reconnect.
A fresh handle for the same client and namespace is permitted. A different
client, model connection, database, or namespace is rejected. After explicitly
closing/replacing a MongoClient, rebuild the runtime with fresh bindings rather
than rebinding an existing runtime.

User and owner index initialization use the guarded injected models. Session,
revocation, and throttle indexes use the guarded injected collections. The
connect-mongo `collectionName` and limiter `tableName` come from the same
validated plan. Login passes only the verified User UUID to the unchanged R2
repository, with the guarded injected owner model.

## Boundaries and unchanged behavior

There is no collection-selection environment variable, HTTP field, cookie,
header, or query parameter. Startup still calls the runtime with only
`connection` and `settings`; it never supplies `bindings`. Environment validation
does not expose a binding field. Credential request bodies remain strict Zod
objects, and unknown collection-selection fields are rejected.

Binding references are copied into a per-call frozen plan. Caller replacement
of an outer object entry cannot change a running runtime. No selected model,
collection, owner, or client is stored in module-level state or installed in a
default model cache by the injection layer. Runtime-local wrappers leave the
original models and handles unmodified.

CSRF, session rotation, cookie flags, expiry, authVersion checks, Argon2id,
revocations, rate-limit budgets, and HTTP errors remain the R4C implementation.
Account mode remains local-only and off by default. Financial HTTP remains
disabled, and public-demo/legacy branches are unchanged.

## Changed files and verification

- Added `server/src/auth/storage-bindings.js`.
- Updated `server/src/auth/runtime.js` and `server/src/auth/security.js`.
- Added `server/test/auth-bindings.test.js`,
  `server/test/auth-bindings.integration.test.js`, and
  `server/test/helpers/auth-storage-double.js`.
- Updated `server/test/auth-storage.test.js` to share metadata-aware doubles,
  and `server/test/account-startup.test.js` to assert startup supplies no bindings.
- Added this document and linked it from the R4C report.

Verified: **276 tests passed; 10 existing live Atlas tests skipped** (19 test
files passed, one skipped). Production Vite build passed. Live test opt-in was
explicitly disabled for the full regression run. The suite adds 28 cases over
the previous 248-test baseline.

Coverage includes unchanged default names, complete selection, partial/invalid
bindings rejected before writes, model/client/namespace mismatches, index
targets, idempotent R2 provisioning, User persistence through the internal
repository, real store and limiter adapters against in-memory collections,
independent concurrent runtimes, caller-object replacement, post-initialization
identity checks, and default model-cache contamination rejection. A real
Mongoose/driver metadata test performs no connection and stubs its insert;
it also exercises same-client native-handle refresh. An HTTP integration test
uses the real auth router, User repository, R2 repository, connect-mongo, and
limiter with in-memory storage: registration, login, current user, logout, and
financial-route denial all pass. Query/header/cookie selectors have no effect;
extra body selectors fail validation. Default collections receive no writes.

## Readiness for R4C.1 and remaining safety work

The internal collection-binding blocker is removed at the mock-tested code
level. Real Atlas persistence, server indexes, races, TTL behavior, and reconnect
authentication still require the separately approved R4C.1 live suite.

Before the first live write, that harness must run metadata preflight, verify
the dedicated account/database/TLS configuration without printing secrets,
exclusively create its five temporary namespaces, and record collection UUIDs
and run ownership. It must reject pre-existing namespaces, reattest identity
after reconnect, and verify ownership before exact cleanup. A name prefix alone
does not prove server-side ownership. Runtime DI is trusted internal composition,
not a sandbox against arbitrary same-process code; callers must not mutate
model/schema/handle internals during an operation. Automatic creation must be
disabled before compiling injected models, not merely checked afterward.

Do not enable private financial HTTP or public account access as part of live
storage verification. No live tests were run in R4C.2.

## Hinglish explanation

Bindings ek complete storage map hai: test ke users, sessions, revocations,
limits aur ledgers sab ek hi unique test prefix mein rahenge. Agar ek bhi
binding missing ya galat connection par ho, index banane se pehle runtime rukta
hai. Production startup yeh map pass nahi karta, isliye purane collection names
same hain. Har runtime apna map capture karta hai; ek test ka owner ya storage
dusre runtime mein global variable ke through leak nahi hota. Real Atlas par
prefix ke saath collection UUID aur ownership bhi verify karna zaroori hai.
