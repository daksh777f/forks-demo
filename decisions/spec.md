# Decision: how should POST /pay be made idempotent?

## Problem

Our payment endpoint can be called more than once with the same `Idempotency-Key`
(client retries, proxy retries, a double-click). A duplicate call must never create
a second real charge, and must return the exact same response as the original call.

## Interface contract (do not change)

See `src/payments/idempotency.js` for the exact function signatures you must
implement: `createStore()` and `handlePayment(store, idempotencyKey, amount, chargeFn)`.

- `chargeFn` represents "actually move money." It must be called **at most once**
  per unique `idempotencyKey`, no matter how many times `handlePayment` is called
  concurrently with that key.
- The first caller for a given key gets back `{ status: 'created', chargeId }`.
- Every subsequent caller with the same key gets back
  `{ status: 'replayed', chargeId }` — the identical `chargeId` from the original call.
- A different `idempotencyKey` is an independent charge.

## Acceptance criteria (frozen — see `test/idempotency.spec.js`, do not modify)

1. Under 50 concurrent calls with the same idempotency key, `chargeFn` is invoked
   exactly once.
2. Exactly one result has `status: 'created'`; the other 49 have
   `status: 'replayed'` with the identical `chargeId`.
3. A different idempotency key produces its own independent `created` result.

## Candidate approaches under consideration

- **A — durable store, unique-constraint semantics.** Treat the idempotency key as
  a uniquely-constrained record in a durable store; concurrent duplicates hit the
  constraint and read back the committed result instead of racing.
- **B — Redis-style keyed lock with TTL.** An atomic "set if not exists" against an
  in-memory key/value store, used as both lock and result cache.
- **C — naive in-process mutex.** The simplest possible approach: no external
  store, just in-process lock/dedup logic.

Each approach is being implemented independently, by a different agent, in its own
branch, without visibility into the other two. This document and the frozen test
are the only shared context between them.
