'use strict';

/**
 * FORKS STUB — see decisions/spec.md for the full contract, and your BRIEF.md
 * (dropped into this worktree separately) for your specific assigned approach.
 *
 * createStore()
 *   Creates and returns whatever state your implementation needs (a Map, a
 *   database handle, a file path — your call). Called once per test run.
 *
 * handlePayment(store, idempotencyKey, amount, chargeFn)
 *   - store:          whatever createStore() returned
 *   - idempotencyKey: string
 *   - amount:         number, in cents
 *   - chargeFn:       async () => ({ chargeId: string })
 *                      Represents "actually move money." Must be invoked AT MOST
 *                      ONCE per unique idempotencyKey, even under concurrent calls.
 *
 *   Returns: Promise<{ status: 'created' | 'replayed', chargeId: string }>
 *     - 'created' the first time a given idempotencyKey is seen
 *     - 'replayed' for every later call with that same key, returning the SAME
 *       chargeId as the original 'created' response
 *
 *   Must be correct when called concurrently (see test/idempotency.spec.js).
 */

async function createStore() {
  throw new Error(
    'not implemented — read decisions/spec.md and your BRIEF.md, then implement createStore()'
  );
}

async function handlePayment(_store, _idempotencyKey, _amount, _chargeFn) {
  throw new Error(
    'not implemented — read decisions/spec.md and your BRIEF.md, then implement handlePayment()'
  );
}

module.exports = { createStore, handlePayment };
