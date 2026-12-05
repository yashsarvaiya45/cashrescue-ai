# R4B: internal identity foundation

This phase adds identity primitives, not registration, login, sessions, or
owner-authorized HTTP routes. The forecast, solver, Gemini workflows, existing
singleton, and public sandbox retain their behavior. No Atlas connection or
database/index provisioning is performed by these changes or their tests.

## User storage contract

The internal `CashRescueUser` model targets the future `users` collection:

| Field | Rule |
| --- | --- |
| `_id` | Server-generated UUID, required and immutable after persistence |
| `email` | Validated, trimmed and lowercased; dots and plus aliases preserved |
| `passwordHash` | Required bounded Argon2id PHC string; excluded from ordinary queries |
| `status` | `active` or `disabled`, default `active` |
| `authVersion` | Nonnegative safe integer, default zero, reserved for session revocation |
| `createdAt`, `updatedAt` | Mongoose-managed timestamps |

The immutable UUID is the future R2 `ownerId`. Email addresses are login
identifiers, not ownership keys, so an email change will not reassign a ledger.

The named unique email index is declared but **not created** in this phase.
`autoCreate` and `autoIndex` are disabled. A future approved setup must establish
the real unique index before allowing registration. A uniqueness declaration
is not a Mongoose validator, and mocked E11000 handling does not prove the
constraint against a real database.

`createUserRepository()` is internal and not imported by the app or startup.
Its `create()` accepts only validated email plus an already generated password
hash. It does not accept caller-controlled ID, account status, session version,
or plaintext password. Future public registration must accept plaintext only
through bounded input validation and call the password service itself; it must
never accept a client-supplied hash. The User model has no automatic hashing
hook, avoiding accidental double hashing.

Ordinary queries exclude `passwordHash`. Both document serialization transforms
remove it, even if explicitly selected. `toUserDTO()` additionally uses an
allowlist, protecting lean query results as well. The explicit internal
`findCredentialsByEmail()` query selects the hash for future credential
verification; its raw result must never be used as an HTTP response. Public
DTOs also omit `authVersion` and Mongoose internals.

Duplicate email index failures map to an internal `DUPLICATE_EMAIL` error.
Unrelated key/database errors are sanitized. Future registration responses must
conceal account existence and must not forward this internal distinction.

## Password policy

- Argon2id version 19; 19,456 KiB (19 MiB) memory, two iterations, one lane.
- 32-byte output and a fresh library-generated random 16-byte salt.
- 15–128 Unicode code points, maximum 512 UTF-8 bytes; malformed UTF-16,
  non-string input, and entirely whitespace passwords are rejected.
- Leading/trailing whitespace, case, and Unicode composition remain significant.
  Passwords are never trimmed, normalized, or silently truncated.
- Verification accepts only the current bounded hash profile. Missing or
  unsupported hashes use a lazily initialized random dummy hash and still return
  false. They never supply attacker-selected memory/iteration parameters to the
  native verifier. Native failures fail closed and do not expose provider errors.

This is an initial minimum work profile, not a measured hosting recommendation.
Benchmark before deployment, and explicitly design hash-profile upgrades before
changing the profile accepted by stored-hash validation. The lazy dummy hash
does not guarantee identical request timing, and must not replace rate limiting,
bounded hashing concurrency, or generic authentication responses.

The only new direct dependency is `argon2`. Its Windows bundled native binding
was exercised with actual hashing and verification. No database or Gemini
credentials are required for the tests.

## Account-mode boundary

`ACCOUNT_MODE` is an explicit `true`/`false` string, defaulting to `false`.
Configuration rejects account mode combined with `PUBLIC_DEMO`, a missing
database URI, or a non-loopback host. Only the placeholder `.env.example` was
updated; no local environment file is changed.

During R4B, requesting account runtime mode throws `ACCOUNT_MODE_NOT_READY`.
Startup performs that check before connecting to MongoDB, creating a provider,
or listening. `createApp({ mode: 'account' })` independently refuses to create an
application, preventing an injected account mode from falling through to the
legacy shared ledger. The flag deliberately cannot enable account HTTP access
until a later approved phase implements sessions and authorization.

## Verification and next phase

Tests use synthetic identities, controlled model doubles, and disconnected
Mongoose models, plus real Argon2id operations. They exercise normalization,
validation, UUID immutability, database projection, serialization, DTO redaction,
duplicate-email mapping, native failures, and account-mode guards. The opt-in
Atlas suite must remain skipped for this phase.

Before account access can be enabled, R4C must implement Mongo-backed sessions,
CSRF protection, login throttling, session rotation/expiry/logout, active-account
checks and generic authentication errors. Owner-scoped HTTP wiring remains its
own subsequent gate. Email ownership verification, recovery, parameter tuning,
and real User-index integration tests are still outstanding.

## Verification on 29 November 2026

The full credential-free suite passed with 200 tests, including 44 new identity,
password, and account-mode cases. All 10 live Atlas cases remained skipped. The
production client build passed. The actual startup-entry test mocks environment
loading, database connection, and HTTP creation; it confirms account mode exits
before any database or listener operation without reading local secrets.

No live MongoDB connection, collection, record, or index was created or modified
in R4B. No registration/login/session routes or frontend auth flows were added.
