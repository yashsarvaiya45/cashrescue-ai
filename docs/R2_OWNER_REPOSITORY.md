# R2: internal owner-scoped repository foundation

This phase adds an internal persistence contract. Authentication and hosted
private workspaces are not enabled. The existing singleton, public sandbox,
local demo, forecast, solver, and Gemini HTTP paths remain in place.

## Contract

`createOwnerScopedMongoRepository({ ownerContext, connection?, model? })` captures
one immutable owner value. `ownerContext` has exactly one nonempty `ownerId`
string. It must eventually come from verified server-side authentication;
validating its shape does **not** verify identity. No route, startup module, or
client imports this factory. Controlled identities appear only in tests.

- `initialize()` explicitly creates an empty ledger or returns the existing one.
  The repository generates the business ID and initial revision; it does not
  accept an owner or snapshot from an HTTP request.
- `read()` reads only the captured owner's ledger and never creates one.
- `read(businessId)` additionally constrains the business ID. Both foreign and
  nonexistent explicit IDs produce `OWNERSHIP_DENIED`, without an unscoped
  lookup. A missing default owned ledger produces `OWNED_LEDGER_NOT_FOUND`.
- `replace(expectedRevision, snapshot)` requires a valid expected UUID and a
  distinct replacement revision. The business ID cannot change. Record business
  IDs, unique record IDs, normalized invoice numbers, and existing financial
  schemas are validated before saving. Owner fields and MongoDB update operators
  in the snapshot are rejected.
- A successful replacement returns `true`; a stale replacement throws the
  existing `STALE_LEDGER` conflict. A disappeared owned ledger is diagnosed
  separately. Owner-specific diagnostics must not be forwarded verbatim by a
  future HTTP boundary; foreign and absent requested resources should share a
  response.

The frozen repository advertises `requiresRevision: true`. The ledger service
honors this for mutations and simulations, preventing its usual optional
revision behavior from bypassing the new contract. Legacy repositories keep
their existing behavior. Use one service instance per owner-bound repository;
never share a service/cache between authenticated owners.

## MongoDB shape and indexes

The new internal `CashRescueOwnerLedger` Mongoose model explicitly uses the
existing `cashrescueledgers` collection:

```text
_id: generated business UUID
ownerId: required immutable string
snapshot: existing validated ledger structure
```

The unique `ownerId` index has a partial filter for string-valued owner IDs.
Owner-backed documents participate; the ownerless legacy singleton does not.
The model disables automatic collection/index creation. On first use of each
repository, `createIndexes()` must succeed before any data operation proceeds.
It adds the declared index and never synchronizes/drops unrelated indexes.
Concurrent initialization handles duplicate-owner insert races by rereading
only that same owner. No singleton migration or deletion occurs.

Updates filter on `_id`, `ownerId`, and `snapshot.revision` together, and `$set`
only `snapshot`. Mongoose marks owner metadata immutable as an additional
application safeguard. Direct database administrator/driver writes can bypass
application restrictions; database credentials must remain server-only.

## Trade-offs and remaining work

Owner lookup uses an index (typically logarithmic lookup cost); reading,
validating, and replacing an embedded ledger still costs O(n) in ledger size and
transfers the whole snapshot. Writes from the same owner contend on one
revision. This preserves single-document atomicity and the current service
without introducing extra collections or financial algorithm changes.

The model deliberately retains the existing validated Mixed snapshot for this
bounded phase. Fully typed subdocuments, document/record limits, payment history,
verified authentication, HTTP authorization/error mapping, and deployment
operations remain future phases. Do not enable hosted private access first.

Tests use synthetic identities, a controlled Mongo model double, and disconnected
Mongoose schema validation. These verify repository filtering and forced write
races, but do not prove a real MongoDB server's unique-index or concurrency
behavior. A disposable MongoDB integration run remains a release prerequisite.

R3D adds an explicitly opted-in real MongoDB verification path using this
repository's model injection. See [isolated integration tests](R3D_MONGO_TESTS.md)
for collection isolation, command auditing, and ownership-checked cleanup.
