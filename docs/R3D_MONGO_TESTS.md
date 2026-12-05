# R3D: isolated MongoDB repository integration tests

The normal credential-free suite remains `npm test`. Live MongoDB tests are
skipped by default and do not load `.env` unless explicitly enabled by:

```powershell
npm.cmd run test:mongo --workspace @cashrescue/server
```

The runner sets the opt-in flag only in its child process. It does not modify
application configuration, environment files, or operating-system settings.
No dependencies are added.

## Before any write

The test loads the server environment through the existing Zod boundary. It
requires the configured non-SRV Atlas URI, `cashrescue_ai`, the dedicated app
account, TLS, and certificate/hostname verification. It verifies the actual
authenticated account and requires only `readWrite` on the intended database.
Inherited URI overrides, broader grants, or an uncertain configuration abort.
Provider failures are sanitized; connection strings and credentials are never
logged.

The repository's existing `model` injection selects the test namespace. The
production schema is obtained from a disconnected connection and cloned into a
model explicitly bound to `cashrescue_test_r3d_<random UUID without hyphens>`.
Both automatic indexing and automatic collection creation are disabled. Before
calling any repository operation, the test verifies the model connection and
collection name. It never compiles the application collection model on the live
connection and never reads an application ledger.

The test exclusively creates its random collection, refusing any existing
namespace. A server-side validator restricts owner IDs to this run's three
fictional owners. The collection UUID is saved for ownership verification.
Only then can repository initialization create indexes and ledgers. Command
monitoring audits collection commands for unexpected namespaces.

## Cases

1. Independent owner ledgers, synthetic invoice persistence, and exact paise forecast.
2. Owner A cannot read or replace B's ledger.
3. Owner B cannot read or replace A's ledger.
4. Inspect the real partial unique owner index and require E11000 on duplicate insertion.
5. Disconnect and reconnect, then compare the exact saved ledger.
6. Missing revision rejection at repository and service boundaries.
7. Stale revision rejection without overwriting current data.
8. Force two preflight reads to see the same revision, then require exactly one
   successful real MongoDB compare-and-set update and one conflict.
9. Reject forged owner fields; verify captured context and Mongoose immutability
   against the stored record. An immutable-only update can return
   `{ acknowledged: false }` because Mongoose removes every update field before
   contacting MongoDB.
10. Concurrent initialization of one additional owner produces one ledger.

## Cleanup

Cleanup checks the exact generated collection name, saved UUID, and run-specific
validator. It inspects only that collection and refuses cleanup if any document
has an unknown owner or unexpected ID. Each known record is deleted with an
individual `_id` plus `ownerId` filter. It verifies ownership again and requires
the collection to be empty before removing that exact run-created collection
and its indexes. It confirms the namespace is absent and closes the connection.
No `dropDatabase`, `deleteMany`, prefix sweep, or application collection cleanup
is used. A failed ownership check leaves resources untouched for review.

An interrupted process or network outage can prevent cleanup. The runner logs
the synthetic collection name after ownership is established so such a failure
can be reviewed; it never automatically sweeps previous runs' collections.

These tests verify the repository against the configured Atlas deployment, not
HTTP authentication, browser flows, Gemini, or production readiness. Application
routes and the financial algorithms are unchanged. Each future live run needs
authorization to create and remove its isolated test resources.

## Verification on 29 November 2026

- The opted-in Atlas suite passed all 10 tests with the dedicated application
  account and TLS verification enabled. The server's index metadata and E11000
  response verified the unique owner constraint. Both CAS writes reached the
  real update operation; exactly one succeeded.
- The credential-free regression suite passed all 156 existing tests, with the
  10 live cases skipped by default. The production client build passed.
- Both live attempts completed ownership-checked cleanup, confirmed the test
  collection absent, and passed the namespace audit. The first attempt had one
  test assertion failure because an immutable-only Mongoose update returns an
  unacknowledged no-op instead of a zero modified count. A disconnected diagnostic
  confirmed that behavior; the assertion was corrected and the full live suite
  passed. The repository implementation did not require changes.
- No application collection, singleton ledger, authentication route, financial
  algorithm, environment file, or hosting configuration was modified.
