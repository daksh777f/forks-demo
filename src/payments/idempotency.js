'use strict';

/**
 * Path C — naive in-process mutex.
 *
 * See decisions/spec.md for the full contract and BRIEF.md for the assigned
 * approach. This is deliberately the simplest reasonable implementation: no
 * external store, no persistence, no network. State lives in a plain Map held
 * in the single Node process.
 *
 * Known, accepted limitations of this path (not worked around):
 *   - State is lost on process restart.
 *   - State is not shared across multiple processes / instances.
 *   - The Map grows unboundedly with distinct keys (no eviction here).
 *
 * Mechanism:
 *   For each idempotencyKey we store a Promise that resolves to the chargeId
 *   produced by the one allowed chargeFn call. The first caller to arrive for
 *   a key synchronously claims the slot (Map check + Map set happen with no
 *   `await` in between, so the event loop cannot interleave another caller),
 *   invokes chargeFn, and returns `{ status: 'created' }`. Every concurrent or
 *   later caller for that key awaits the same Promise and returns
 *   `{ status: 'replayed' }` with the identical chargeId.
 */

/**
 * Creates and returns the in-process state for idempotency tracking.
 * Called once per test run (and once per real server bootstrap).
 *
 * @returns {Promise<Map<string, { promise: Promise<string> }>>}
 */
async function createStore() {
  // A Map keyed by idempotencyKey. Each value wraps a Promise that resolves
  // to the chargeId string once the single allowed chargeFn call completes.
  return new Map();
}

/**
 * Handles an idempotent payment. See decisions/spec.md for the full contract.
 *
 * @param {Map<string, { promise: Promise<string> }>} store
 * @param {string} idempotencyKey
 * @param {number} amount
 * @param {() => Promise<{ chargeId: string }>} chargeFn
 * @returns {Promise<{ status: 'created' | 'replayed', chargeId: string }>}
 */
async function handlePayment(store, idempotencyKey, amount, chargeFn) {
  // Fast path: a slot already exists for this key (in-flight or already
  // resolved). Await the shared charge result and replay it. Awaiting an
  // already-resolved Promise yields immediately, so post-completion callers
  // are handled by this same branch.
  const existing = store.get(idempotencyKey);
  if (existing) {
    const chargeId = await existing.promise;
    return { status: 'replayed', chargeId };
  }

  // We are the first caller for this key. The check above and the set below
  // contain no `await`, so on the single-threaded Node event loop no other
  // caller can slip in between them — this synchronous stretch is our
  // in-process "mutex".
  let resolveChargeId;
  let rejectChargeId;
  const promise = new Promise((resolve, reject) => {
    resolveChargeId = resolve;
    rejectChargeId = reject;
  });
  store.set(idempotencyKey, { promise });

  try {
    const result = await chargeFn();
    const chargeId = result.chargeId;
    // Fulfil the shared promise so everyone awaiting gets the same chargeId.
    resolveChargeId(chargeId);
    return { status: 'created', chargeId };
  } catch (err) {
    // On failure the charge didn't happen (or its result is unusable). Drop
    // the slot so a later retry can attempt the charge again rather than
    // forever replaying a failure. Reject the shared promise so any
    // in-flight awaiters see the same error as the initiator.
    store.delete(idempotencyKey);
    rejectChargeId(err);
    throw err;
  }
}

module.exports = { createStore, handlePayment };