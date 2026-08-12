'use strict';

// FROZEN — do not modify. This file defines "correct" for every fork.
// The Judge overwrites this exact file from `main` onto every fork branch
// before scoring, so no branch can pass by weakening the test.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore, handlePayment } = require('../src/payments/idempotency');

test('exactly one charge is created under 50 concurrent identical requests', async () => {
  const store = await createStore();
  let chargeCalls = 0;

  const chargeFn = async () => {
    chargeCalls += 1;
    // Simulate real charge latency so the race is actually exercised, not
    // resolved by accident because everything happens synchronously.
    await new Promise((resolve) => setTimeout(resolve, 15 + Math.random() * 15));
    return { chargeId: `ch_${chargeCalls}` };
  };

  const KEY = 'idem-key-abc123';
  const calls = Array.from({ length: 50 }, () =>
    handlePayment(store, KEY, 500, chargeFn)
  );
  const results = await Promise.all(calls);

  assert.equal(chargeCalls, 1, `expected exactly 1 real charge, got ${chargeCalls}`);

  const created = results.filter((r) => r.status === 'created');
  const replayed = results.filter((r) => r.status === 'replayed');

  assert.equal(created.length, 1, `expected exactly 1 'created' result, got ${created.length}`);
  assert.equal(replayed.length, 49, `expected 49 'replayed' results, got ${replayed.length}`);

  const chargeId = created[0].chargeId;
  for (const r of replayed) {
    assert.equal(r.chargeId, chargeId, "every 'replayed' result must return the original chargeId");
  }
});

test('a different idempotency key is an independent charge', async () => {
  const store = await createStore();
  let chargeCalls = 0;
  const chargeFn = async () => {
    chargeCalls += 1;
    return { chargeId: `ch_${chargeCalls}` };
  };

  const a = await handlePayment(store, 'key-A', 100, chargeFn);
  const b = await handlePayment(store, 'key-B', 100, chargeFn);

  assert.equal(a.status, 'created');
  assert.equal(b.status, 'created');
  assert.notEqual(a.chargeId, b.chargeId);
  assert.equal(chargeCalls, 2);
});
