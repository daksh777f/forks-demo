# forks-demo — Blind-Fork Idempotent Payments, Reconciled

> Three independent agents. One frozen contract. No visibility into each other.
> A real `git merge` reconciles their answers into one payment-idempotency core
> that holds up under concurrency **and** failure.

`forks-demo` is a small, sharp demonstration of a hard distributed-systems
problem — making `POST /pay` idempotent — solved three times in parallel by
blinded agents, then reconciled by a real git merge into a single production-shaped
core. It ships the contract, the frozen acceptance test, the three independent
implementations, the extended failure evaluation, and the reconciled result.

The current branch (`final/reconciled`) is the **reconciled core**: the
Redis-style `SETNX` design from Path B, with the correct failure-propagation
behavior that none of the blinds achieved cleanly. It passes the frozen
acceptance test *and* all five extended evaluations, with no unhandled rejections.

---

## The core of building this project

This repo is not primarily about payment code. It is about a **method** for
arriving at trustworthy distributed-systems code:

1. **Freeze a contract before anyone codes.** One interface (`createStore`,
   `handlePayment`) and one frozen acceptance test (`test/idempotency.spec.js`)
   are the only shared context. The test file is marked `FROZEN — do not modify`
   and the Judge overwrites it from `main` onto every fork before scoring, so no
   branch can pass by weakening the test.
2. **Fork blindly.** Three agents each implement the same contract in an isolated
   branch with **no visibility into the other two**. They cannot copy each other,
   agree on a shape, or converge on a local optimum. Independent reasoning, not
   consensus, is the point.
3. **Evaluate harder than the happy path.** The frozen test exercises 50
   concurrent identical requests → exactly one charge. The extended evaluation
   (E1–E5) adds the failure path, retry, independent keys, and replay-vs-retry
   semantics — the cases that separate a correct idempotency layer from one that
   merely survives the demo.
4. **Reconcile with a real merge, not a rewrite.** A fourth pass takes the
   production-shaped design (Path B's `SETNX`) and grafts the failure-propagation
   correctness onto it via an actual commit (`reconcile redis idempotency with
   failure propagation`). The winner is not "the best fork" — it is the
   combination no single fork achieved on its own.

That loop — **freeze → blind-fork → stress → reconcile** — is the bone structure
of this project, and it generalizes well beyond payments.

---

## The problem

A payment endpoint can be called more than once with the same `Idempotency-Key`
(client retries, proxy retries, a double-click). A duplicate call must **never**
create a second real charge, and must return the same response as the original
call. Concretely, the frozen contract requires:

| # | Requirement |
|---|-------------|
| 1 | `chargeFn` is invoked **at most once** per unique idempotency key, no matter how many times `handlePayment` is called concurrently with that key. |
| 2 | The first caller for a key receives `{ status: 'created', chargeId }`. |
| 3 | Every subsequent caller with the same key receives `{ status: 'replayed', chargeId }` — the identical `chargeId` from the original call. |
| 4 | A different idempotency key is an independent charge. |
| 5 | Under 50 concurrent identical requests, `chargeFn` runs exactly once. |

---

## Architecture

The reconciled core is a single in-process key/value store (a `Map`) used as
both a lock and a result cache, with three states per idempotency key:

```mermaid
flowchart TD
    REQ["handlePayment(store, key, amount, chargeFn)"] --> READ["Read entry for key<br/>(synchronous: no await before decision)"]
    READ --> S_DONE{entry state?}
    S_DONE -->|"absent"| ACQUIRE
    S_DONE -->|"pending"| WAIT["Await entry.promise<br/>→ replayed, chargeId"]
    S_DONE -->|"done + fresh"| REPLAY_CACHE["Replay cached chargeId<br/>→ replayed, chargeId"]
    S_DONE -->|"done + expired"| CLEAR["delete(key) → absent"]
    CLEAR --> ACQUIRE

    ACQUIRE["SETNX: write {state:'pending', promise}<br/>synchronously BEFORE any await"]
    ACQUIRE --> RUN["await chargeFn()"]
    RUN -->|"success"| PUBLISH["resolve(chargeId)<br/>store {state:'done', chargeId, expiresAt=now+TTL}<br/>→ created, chargeId"]
    RUN -->|"failure"| RELEASE["reject(promise) so all waiters see the failure<br/>delete(key) so an honest retry can proceed<br/>re-throw"]
```

**Why this is correct and race-free (in-process):** Node runs JavaScript on a
single thread. The block `get(key) → decide → set(key, 'pending')` contains no
`await`, so no other async task can observe a half-written state or interleave
its own `set` between the check and the set. This is the in-process analogue of
Redis `SETNX`, which is atomic on the server side for the same structural reason
(single-threaded command dispatch).

**The TTL lives on the cached *result*, not the lock.** A pending entry has no TTL
on purpose — expiring a lock mid-flight would let a duplicate through while the
charge is still running. Only the `done` result is TTL-cached (`RESULT_TTL_MS`).
On failure the lock is released and the shared promise is **rejected** (not
resolved), so all concurrent waiters observe exactly one failure and a genuine
retry can proceed.

---

## Full workflow — from spec to reconciled core

```mermaid
flowchart LR
    subgraph FREEZE["1. Freeze"]
        SPEC["decisions/spec.md<br/>interface contract"] -.shared.-> F1 & F2 & F3
        FROZEN["test/idempotency.spec.js<br/>FROZEN acceptance test"]
    end

    subgraph BLIND["2. Blind forks (no visibility between agents)"]
        F1["fork/postgres-lock<br/>Path A — SQLite unique constraint"]
        F2["fork/redis-setnx<br/>Path B — Redis SETNX + TTL"]
        F3["fork/inprocess-mutex<br/>Path C — naive in-process mutex"]
    end

    FROZEN ==>|"Judge overwrites test onto each fork"| F1 & F2 & F3

    subgraph JUDGE["3. Evaluate"]
        FROZEN2["frozen happy-path test<br/>50 concurrent → 1 charge"]
        EXT["extended evaluation<br/>E1–E5: failure, retry, replay"]
    end

    F1 --> JUDGE
    F2 --> JUDGE
    F3 --> JUDGE

    subgraph RECONCILE["4. Reconcile via real git merge"]
        BASE["Path B base:<br/>production-shaped SETNX"]
        FIX["+ failure propagation<br/>(reject shared promise on throw)"]
        FINAL["branch: final/reconciled<br/>5/5 extended + no unhandled rejection"]
    end

    JUDGE -->|"Path B passes happy path, fails E2"| BASE
    JUDGE -->|"Path C passes E2 but leaks an unhandled rejection"| FIX
    BASE --> FINAL
    FIX --> FINAL
```

---

## The three forks

| Path | Approach | Branch | Extended score | Failure-path behavior |
|---|---|---|---:|---|
| **A** | Durable store, unique-constraint semantics (SQLite, primary-key `Idempotency-Key`) | `fork/postgres-lock` | 4/5 | E2 FAIL — on a failed charge it deletes the `PENDING` row; a concurrent caller observes the gap and re-runs the charge. Observed: **10 charge calls instead of 1.** |
| **B** | Redis-style keyed lock with TTL (`SETNX` + cached `done` result) | `fork/redis-setnx` | 4/5 | E2 FAIL — releases the lock on throw but `resolve`s the shared promise with `undefined`; waiters return a bogus `replayed` while a new caller starts a second charge. |
| **C** | Naive in-process mutex | `fork/inprocess-mutex` | 5/5\* | Behaviorally correct on all five, but Node reported an **unhandled rejection** after E3 — a failure-path correctness leak, not a silent bug. |

The reconciliation takes **Path B** (production-shaped, TTL-cached, the design
you would actually ship) and applies the single fix that makes its failure path
correct: on `chargeFn` throw, **reject** the shared pending promise instead of
resolving it with `undefined`. The diff is nine lines:

```diff
-  const pending = new Promise((resolve) => {
-    resolvePending = resolve;
+  let rejectPending;
+  const pending = new Promise((resolve, reject) => {
+    resolvePending = resolve;
+    rejectPending = reject;
   });

     store.delete(idempotencyKey);
-    resolvePending(undefined);
+    rejectPending(err);
     throw err;
```

That one change turns 4/5 + a latent bug into **5/5, clean**.

---

## Extended evaluation results

| Test | Property | Path A | Path B | Path C | **final/reconciled** |
|---|---|---:|---:|---:|---:|
| E1 | Sequential replay returns the original charge ID | PASS | PASS | PASS | **PASS** |
| E2 | Concurrent charge failure executes once and propagates to all waiters | FAIL | FAIL | PASS | **PASS** |
| E3 | A failed charge can be retried successfully | PASS | PASS | PASS\* | **PASS** |
| E4 | Independent keys can execute concurrently | PASS | PASS | PASS | **PASS** |
| E5 | A replay ignores a changed retry amount and returns the original result | PASS | PASS | PASS | **PASS** |
| **Behavioral assertions** | | 4/5 | 4/5 | 5/5\* | **5/5** |
| Unhandled rejection after E3 | | none | none | one | **none** |

---

## Specs & benchmarks — why `final/reconciled` outperforms

### Correctness (the hard part)

- **Frozen acceptance test: PASS** — 50 concurrent identical requests produce
  exactly one `chargeFn` call, exactly one `created`, 49 `replayed`, all sharing
  the same `chargeId`. Run it:

  ```
  npm test
  # ✔ exactly one charge is created under 50 concurrent identical requests
  # ✔ a different idempotency key is an independent charge
  # pass 2 / fail 0
  ```

- **Extended evaluation: 5/5, clean** — the only implementation in this set that
  passes every failure/retry property **with no unhandled rejection**. Paths A
  and B fail E2 outright (multiple charges under concurrent failure); Path C leaks
  an unhandled rejection after E3. `final/reconciled` holds the production-shaped
  `SETNX` design *and* correct failure propagation.

### Performance (rough, relative — not lab-grade)

`scripts/bench.js` runs the same 50-concurrent-call scenario as the frozen test
and reports wall-clock time. On this branch:

```
npm run bench
# chargeFn called 1 time(s) (should be 1)
# 50 concurrent calls resolved in ~33–42ms    (across 3 runs)
```

| Metric | Value | Notes |
|---|---|---|
| `chargeFn` invocations for 50 concurrent identical requests | **1** | The invariant the contract demands. |
| 50-concurrent-call wall-clock | **~33–42 ms** | Dominated by the single simulated charge latency (15–30 ms); replay is essentially free (one `Map.get` + a resolved-promise await). |
| Replay cost (post-`done`) | one `Map.get` + a TTL check | Cheaper than the original charge by definition; no lock reacquired. |
| External dependencies | **0** | No SQLite, no Redis, no I/O. The reconciled core is a single `Map` and ~110 lines of code. Nothing to provision, nothing to lose. |

The benchmark is deliberately honest: it is a rough relative comparison used by
the Judge across branches, not lab-grade benchmarking. What matters is that the
correctness invariant (`chargeFn === 1`) holds at concurrency while the total
cost is bounded by one real charge — replays pay nothing.

### Why it outperforms the other forks

- **vs Path A (durable store):** A is the most "serious-looking" approach
  (persisted idempotency records, multi-process ready), but its failure path has
  a TOCTOU race — deleting the `PENDING` row on failure opens a window where a
  concurrent caller observes the gap and re-runs the charge. Under concurrent
  failure, A executed `chargeFn` **10 times** instead of 1. `final/reconciled`
  keeps the lock held across the failure by rejecting the shared promise, so
  every waiter sees one failure and only a single post-failure retry is possible.
- **vs Path B (original):** B is the *base* of the reconciliation, so this is the
  cleanest comparison: identical design, identical happy path, but B resolved the
  shared pending promise with `undefined` on failure. That made waiters return a
  bogus `replayed` result while a new caller started a second charge. Replacing
  `resolvePending(undefined)` with `rejectPending(err)` is the entire fix.
- **vs Path C (in-process mutex):** C passed all five behavioral assertions but
  leaked an unhandled rejection after E3 — a failure-path correctness concern that
  silently corrupts process state in production. `final/reconciled` is built on
  the production-shaped `SETNX`+TTL cache rather than a bare mutex, and its
  failure handling is clean (reject → delete → re-throw; no dangling promises).

---

## Project layout

```
.
├── decisions/
│   └── spec.md                  # The frozen contract & candidate approaches
├── src/payments/
│   └── idempotency.js           # Reconciled core (Path B + failure propagation)
├── test/
│   └── idempotency.spec.js      # FROZEN acceptance test — defines "correct"
├── scripts/
│   └── bench.js                 # Rough relative benchmark (50 concurrent calls)
├── REPORT.md                    # Full fork reconciliation report (extended eval)
└── README.md                    # This file
```

## Branch map

| Branch | What it is |
|---|---|
| `main` | Scaffold: contract, frozen test, stubs. |
| `fork/postgres-lock` | Path A — durable store / unique constraint (blind). |
| `fork/redis-setnx` | Path B — Redis-style `SETNX` + TTL (blind). |
| `fork/inprocess-mutex` | Path C — naive in-process mutex (blind). |
| `final/reconciled` | **Reconciled core** — Path B + failure propagation. |

---

## Quick start

Requires Node `>=20`.

```bash
# Acceptance test (frozen contract)
npm test

# Rough relative benchmark
npm run bench
```

To reproduce the full blind-fork evaluation against the three independent
implementations:

```bash
git checkout fork/postgres-lock   && npm test
git checkout fork/redis-setnx     && npm test
git checkout fork/inprocess-mutex && npm test
git checkout final/reconciled     && npm test
```

The full reasoning — approach-by-approach strengths, the extended evaluation, and
the observed failure modes — is in [`REPORT.md`](./REPORT.md).

---

## License

Private demo. See the upstream repository for terms.