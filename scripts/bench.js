'use strict';

// Optional. Runs the same 50-concurrent-call scenario as the frozen test but
// reports wall-clock timing instead of asserting. Used by the Judge for a
// rough, relative comparison across branches — not lab-grade benchmarking.
//
// Usage: node scripts/bench.js

const { createStore, handlePayment } = require('../src/payments/idempotency');

async function main() {
  const store = await createStore();
  let chargeCalls = 0;

  const chargeFn = async () => {
    chargeCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 15 + Math.random() * 15));
    return { chargeId: `ch_${chargeCalls}` };
  };

  const KEY = 'bench-key';
  const start = Date.now();
  const calls = Array.from({ length: 50 }, () =>
    handlePayment(store, KEY, 500, chargeFn)
  );
  await Promise.all(calls);
  const elapsed = Date.now() - start;

  console.log(`chargeFn called ${chargeCalls} time(s) (should be 1)`);
  console.log(`50 concurrent calls resolved in ${elapsed}ms`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
