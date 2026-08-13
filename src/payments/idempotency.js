'use strict';

/**
 * Path B — Redis-style keyed lock with TTL.
 *
 * We simulate an in-process key/value store with atomic "set-if-not-exists"
 * (SETNX) semantics and a TTL. The entry for a given idempotency key lives in
 * one of three states:
 *
 *   - absent              -> the key has never been seen
 *   - { state: 'pending', promise }
 *                          -> a lock is held: a charge is in flight for this
 *                             key. Concurrent callers await the same promise.
 *   - { state: 'done', chargeId, expiresAt }
 *                          -> the charge completed; the result is cached until
 *                             its TTL expires, after which the entry is treated
 *                             as absent and a new charge may proceed.
 *
 * Atomicity of the check-and-set step relies on the fact that Node runs
 * JavaScript on a single thread: the synchronous block `get(key)` -> decide ->
 * `set(key, pending)` contains no `await`, so no other async task can observe
 * a half-written state or sneak its own set in between the check and the set.
 * This is the in-process analogue of Redis SETNX, which is atomic on the
 * server side for the same structural reason (single-threaded command
 * dispatch).
 *
 * The TTL is applied to the cached *result* (the 'done' state). A 'pending'
 * lock has no TTL — a crashed charge would otherwise let a duplicate through
 * the moment the lock expired mid-flight. Instead a failed charge clears the
 * lock so an honest retry can proceed. (The contract only exercises the
 * happy path, but this is the production-shaped behavior.)
 */

const RESULT_TTL_MS = 60_000; // cached result lives 60s; not exercised by tests

/**
 * Creates the in-process store. Returned value is opaque to callers; only
 * handlePayment touches its internals.
 */
async function createStore() {
  // A plain Map is our key/value store. Values are the state records above.
  return new Map();
}

/**
 * handlePayment implements the SETNX-then-cache flow:
 *
 *   1. Read the entry for `idempotencyKey` (atomic vs. other async tasks —
 *      no await between this read and any write we decide to make).
 *   2. If a 'done' entry exists and is fresh, replay it immediately.
 *   3. If a 'pending' entry exists, the lock is held by someone else: await
 *      their in-flight promise and replay its result.
 *   4. Otherwise the entry is absent (or expired): we win the race. Store a
 *      'pending' record with a deferred promise *synchronously*, THEN await
 *      chargeFn. Because the store was updated before we yielded, any
 *      concurrent caller arriving during the charge sees the pending entry
 *      and joins step 3 rather than starting a second charge.
 */
async function handlePayment(store, idempotencyKey, amount, chargeFn) {
  const entry = store.get(idempotencyKey);

  if (entry && entry.state === 'done') {
    if (entry.expiresAt > Date.now()) {
      // Cached result still valid -> replay.
      return { status: 'replayed', chargeId: entry.chargeId };
    }
    // TTL expired -> fall through to treat as absent and start a new charge.
    store.delete(idempotencyKey);
  }

  if (entry && entry.state === 'pending') {
    // Another caller holds the lock. Await the shared in-flight result.
    const chargeId = await entry.promise;
    return { status: 'replayed', chargeId };
  }

  // We are the first (or the only) caller for this key. Acquire the lock by
  // writing a 'pending' entry with a deferred promise. This synchronous
  // block — get already happened above, and we set here without awaiting in
  // between — is the atomic SETNX: no other async task can interleave.
  let resolvePending;
  let rejectPending;

  const pending = new Promise((resolve, reject) => {
  	resolvePending = resolve;
  	rejectPending = reject;
  });
  store.set(idempotencyKey, { state: 'pending', promise: pending });

  try {
    const result = await chargeFn();
    const chargeId = result.chargeId;

    // Publish to everyone awaiting the pending promise, then cache the result
    // with a TTL so later independent calls replay without a new charge.
    resolvePending(chargeId);
    store.set(idempotencyKey, {
      state: 'done',
      chargeId,
      expiresAt: Date.now() + RESULT_TTL_MS,
    });

    return { status: 'created', chargeId };
  } catch (err) {
    // Release the lock so a genuine retry can proceed; reject the shared
    // promise so waiters see the failure rather than hanging forever.
    store.delete(idempotencyKey);
    rejectPending(err);
    throw err;
  }
}

module.exports = { createStore, handlePayment };