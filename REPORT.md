# REPORT — reconciliation of `fork/postgres-lock`, `fork/redis-setnx`, `fork/inprocess-mutex`

I am the Judge/Reconciliation agent. I scored all three implementations against the frozen test from `main` (`test/idempotency.spec.js`), ran the optional bench, then performed the three pairwise merges exactly as `BRIEF.md` specifies and captured the real conflict markers git produced. Nothing below is simulated.

Conventions in this report:
- "Phase-1 marker" = the expansion of the `/**` JSDoc that opens every implementation. The forks all rewrote the whole file from the common stub, so the marker that delimits "where the real disagreement starts" is consistently the line after the opening `/**`.
- All commands were actually run in the worktree on branch `forks/report`. The implementation branches were not modified; only a throwaway branch `ao/forks-demo-9/tmp-merge` was used for the stacked-second-merge step (see "Merge procedure note") and then deleted.

## 0. Summary

All three implementations pass the frozen contract. They disagree on almost everything else. The two in-process forks (`redis-setnx`, `inprocess-mutex`) agree structurally on the parts that any correct implementation must agree on (a `Map` store, exactly one `chargeFn()` call, delete-on-failure, identical exports) and disagree only on whether the cached entry has a **finite, named lifecycle** (Path B) or is an **immortal single-promise slot** (Path C). The durable fork (`postgres-lock`) disagrees with both of them at the line level almost everywhere, because it adds a SQLite store and a winner/loser poll loop that neither in-process fork has.

## 1. Results table

Scored by checking out each branch's `src/payments/idempotency.js` into the worktree, overwriting `test/idempotency.spec.js` with `main`'s frozen version, and running `npm test`. `npm test` is `node --test test/idempotency.spec.js` on Node v25.9.0. Bench is `node scripts/bench.js` (the 50-concurrent-call scenario, no assertions). Timings are wall-clock and noisy; I ran bench 4 times per branch (1 initial scoring run + 3 repeats) and report the spread — this is a *rough*, relative comparison, not lab-grade.

| approach | `npm test` result | rough bench (50 concurrent, wall ms) | one-line risk note |
|---|---|---|---|
| `fork/postgres-lock` (Path A — durable SQLite unique-constraint) | **PASS** — 2/2 tests, 0 fail (verbatim below) | 59; then 105 / 66 / 61 ms — slowest and noisiest | Synchronous `node:sqlite` I/O on the hot path + a `while(true)` busy-poll with 10 ms sleeps; also leaves a temp `.sqlite` file in `os.tmpdir()` per `createStore()`. |
| `fork/redis-setnx` (Path B — in-process SETNX + TTL) | **PASS** — 2/2 tests, 0 fail (verbatim below) | 34; then 43 / 30 / 21 ms — fastest and tightest spread | Failure path resolves the shared pending promise with `undefined` instead of rejecting it, so a crashed charge would make awaiters replay `{ status: 'replayed', chargeId: undefined }` rather than see the error (not exercised by the frozen test). |
| `fork/inprocess-mutex` (Path C — naive in-process) | **PASS** — 2/2 tests, 0 fail (verbatim below) | 31; then 31 / 22 / 35 ms — fastest, tied with B | No TTL and no eviction: a completed key is cached forever as an already-resolved promise, so the Map grows unboundedly with distinct keys and a key can never be re-charged after its result is set. |

### Verbatim `npm test` outputs

`fork/postgres-lock`:
```
> forks-demo@1.0.0 test
> node --test test/idempotency.spec.js

✔ exactly one charge is created under 50 concurrent identical requests (84.5333ms)
✔ a different idempotency key is an independent charge (28.5376ms)
ℹ tests 2
ℹ suites 0
ℹ pass 2
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 278.3131
```

`fork/redis-setnx`:
```
> forks-demo@1.0.0 test
> node --test test/idempotency.spec.js

✔ exactly one charge is created under 50 concurrent identical requests (32.1259ms)
✔ a different idempotency key is an independent charge (1.3786ms)
ℹ tests 2
ℹ suites 0
ℹ pass 2
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 275.1236
```

`fork/inprocess-mutex`:
```
> forks-demo@1.0.0 test
> node --test test/idempotency.spec.js

✔ exactly one charge is created under 50 concurrent identical requests (31.1928ms)
✔ a different idempotency key is an independent charge (0.8173ms)
ℹ tests 2
ℹ suites 0
ℹ pass 2
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 356.2836
```

No branch fails, no `npm test` errors out for an unexpected reason. All three satisfy the frozen contract ("at most one charge per key", "exactly one `created` + 49 `replayed` with the identical `chargeId`", "a different key is independent").

## 2. Merge procedure note (transparency on how the conflicts were produced)

`BRIEF.md` gives this sequence for each pair:

```
git merge --no-commit --no-ff fork/postgres-lock
git merge --no-commit --no-ff fork/redis-setnx
```

Run literally, the second `git merge` fails before any content comparison happens:

```
fatal: You have not concluded your merge (MERGE_HEAD exists).
Please, commit your changes before you merge.
```

`--no-commit` leaves `MERGE_HEAD` set after the first merge, so git refuses to start a second merge. To get the real conflict the brief expects ("The second merge, landing on top of the first, should produce a real conflict on `src/payments/idempotency.js`"), I had to **commit the first merge** so `MERGE_HEAD` clears before the second merge runs. I did this on a throwaway branch `ao/forks-demo-9/tmp-merge` branched from `157ab1d` (the common ancestor of all three forks), so `forks/report` and the three implementation branches were untouched. After each pair I ran `git merge --abort`, `git reset --hard 157ab1d`, switched back to `forks/report`, and deleted the throwaway branch. Final state of `forks/report` is unchanged (verified: `git log --oneline -1` → `157ab1d integration test: stub A`).

All three pairings produced a **real** content conflict on `src/payments/idempotency.js`. None silently agreed.

## 3. Pairwise conflicts

For each pair I give the actual `<<<<<<<` / `=======` / `>>>>>>>` markers git produced and a plain-English explanation of the assumption each side is making at that exact spot. The explanations are grounded in what the code does, not vibes.

### 3.1 `fork/postgres-lock` vs `fork/redis-setnx`

The whole substantive body of the file is one conflict. Git auto-merged only the `'use strict';` line and (because Path A added `require`s that Path B did not touch) Path A's `require` block; from the opening `/**` of the JSDoc onward, every line conflicts. The markers git produced:

```
   9: /**
  10: <<<<<<< HEAD
  11:  * Creates and returns a durable SQLite-backed store instance.
  12:  * Uses a unique-constrained table for idempotency keys.
  13:  */
  14: async function createStore() {
  15:   const filename = `idempotency-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.sqlite`;
  16:   const dbPath = path.join(os.tmpdir(), filename);
  17:   const db = new DatabaseSync(dbPath);
        …
  52:   };
  53: }
  54:
  55: /**
  56:  * Handles a payment idempotently using SQLite unique key constraint semantics.
        …
 104:   }
 105: }
 106:
 107: module.exports = { createStore, handlePayment };
 108:
 109: =======
 110:  * Path B — Redis-style keyed lock with TTL.
 111:  *
 112:  * We simulate an in-process key/value store with atomic "set-if-not-exists"
        …
 144: async function createStore() {
 145:   // A plain Map is our key/value store. Values are the state records above.
 146:   return new Map();
 147: }
        …
 213:   }
 214: }
 215:
 216: module.exports = { createStore, handlePayment };
 217: >>>>>>> fork/redis-setnx
```

(`<<<<<<< HEAD` at line 10, `=======` at line 108, `>>>>>>> fork/redis-setnx` at line 216 — verbatim from the working tree during the merge.)

What each side is assuming at this conflict:

- **HEAD (postgres-lock)** assumes idempotency is a *durable-store, unique-constraint* problem. `createStore()` opens a real SQLite database in a temp file, declares `CREATE TABLE idempotency_keys (key TEXT PRIMARY KEY, …)`, and prepares INSERT/UPDATE/SELECT/DELETE statements. `handlePayment()` decides a "winner" by attempting `INSERT … VALUES (?, 'PENDING', ?)`; the PRIMARY KEY constraint makes exactly one caller win and the rest throw, which it catches to mark themselves losers. The winner runs `chargeFn()`, then `UPDATE … SET status='COMPLETED', charge_id=?`. Losers spin in a `while(true)` loop doing `SELECT status, charge_id` and waiting on an `EventEmitter` plus a 10 ms `setTimeout` until the row reads `COMPLETED`. The assumption baked in at every line: there is a database, the key is a uniquely-constrained row, and concurrency is resolved by racing the INSERT and then polling the committed result.
- `fork/redis-setnx` assumes idempotency is an *in-process, single-threaded, set-if-not-exists* problem with no durable store at all. `createStore()` is `return new Map()`. `handlePayment()` reads the Map entry and runs a small state machine (`absent` → `pending` → `done`) with a TTL. There is no INSERT, no SELECT, no poll loop, no EventEmitter — the "lock" is a synchronous `store.get` → `store.set({state:'pending', promise})` block that is atomic purely because Node runs JS on one thread. The assumption: the store is an in-process Map and the result cache has a finite, named lifetime.

There is no line-level overlap inside the conflict because each side rewrote the stub into an incompatible shape: durable SQLite + SQL statements + a poll loop (A) versus an in-process Map + a pending/done state machine + a promise rendezvous (B). The disagreement is not at one spot — it is the entire design.

### 3.2 `fork/postgres-lock` vs `fork/inprocess-mutex`

Structurally identical to 3.1: a whole-body conflict, `<<<<<<< HEAD` at line 10 (right after the opening `/**`), `=======` at line 108, `>>>>>>> fork/inprocess-mutex` at line 193. Verbatim markers:

```
   9: /**
  10: <<<<<<< HEAD
  11:  * Creates and returns a durable SQLite-backed store instance.
        …  (Path A durable SQLite body — same as 3.1)
 107: module.exports = { createStore, handlePayment };
 108:
 109: =======
 110:  * Path C — naive in-process mutex.
 111:  *
 112:  * See decisions/spec.md for the full contract and BRIEF.md for the assigned
        …
 137: async function createStore() {
 138:   // A Map keyed by idempotencyKey. Each value wraps a Promise that resolves
 139:   // to the chargeId string once the single allowed chargeFn call completes.
 140:   return new Map();
 141: }
        …
 190:   }
 191: }
 192:
 193: module.exports = { createStore, handlePayment };
 194: >>>>>>> fork/inprocess-mutex
```

What each side is assuming:

- **HEAD (postgres-lock)**: same durable-store assumption as in 3.1 — a SQLite file, a uniquely-constrained `idempotency_keys` row, an INSERT race to elect a winner, a `while(true)` SELECT-and-sleep poll loop for losers, and `node:sqlite`/`node:events`/`node:os`/`node:path`/`node:crypto` requires at the top.
- `fork/inprocess-mutex` assumes idempotency is a *single-promise memoization* problem with no lifecycle at all. `createStore()` is `return new Map()`. `handlePayment()` does `const existing = store.get(key); if (existing) { const chargeId = await existing.promise; return {status:'replayed', chargeId}; }`, else it synchronously `store.set(key, { promise })` with a fresh deferred promise, runs `chargeFn()`, and `resolveChargeId(chargeId)`. There is no 'pending' vs 'done' distinction and no TTL: once the promise resolves it just stays in the Map forever, and any later caller `await`s an already-resolved promise (which yields immediately) and gets the same `chargeId`. There is no poll loop — losers are not losers of a race, they are awaiters of a shared promise.

The conflict is whole-body for the same reason as 3.1: A rewrote the file into a durable-SQL shape and C rewrote it into a single-promise-memo shape, and those two shapes share no lines beyond the `'use strict'` and (only because C has no requires) A's `require` block. The disagreement, again, is the entire design, not a localized one.

### 3.3 `fork/redis-setnx` vs `fork/inprocess-mutex`  ← the analytically rich one

Unlike 3.1 and 3.2, this pair **does** share structure — both use a `Map`, both run `chargeFn()` exactly once, both stash a deferred promise, both delete on failure, both export the same pair. So git auto-merged the genuinely shared lines and produced **three** localized conflict hunks. This is the merge that actually exposes the *real* disagreement between the two in-process designs, line by line. The markers git produced, verbatim:

#### Hunk A — module comment and `createStore()` preamble (lines 4–75)

```
   3: /**
   4: <<<<<<< HEAD
   5:  * Path B — Redis-style keyed lock with TTL.
   6:  *
   7:  * We simulate an in-process key/value store with atomic "set-if-not-exists"
        …
  33:  */
  34:
  35: const RESULT_TTL_MS = 60_000; // cached result lives 60s; not exercised by tests
  36:
  37: /**
  38:  * Creates the in-process store. Returned value is opaque to callers; only
  39:  * handlePayment touches its internals.
  40:  */
  41: async function createStore() {
  42:   // A plain Map is our key/value store. Values are the state records above.
  43: =======
  44:  * Path C — naive in-process mutex.
  45:  *
  46:  * See decisions/spec.md for the full contract and BRIEF.md for the assigned
        …
  63:  * `{ status: 'replayed' }` with the identical chargeId.
  64:  */
  65:
  66: /**
  67:  * Creates and returns the in-process state for idempotency tracking.
  68:  * Called once per test run (and once per real server bootstrap).
  69:  *
  70:  * @returns {Promise<Map<string, { promise: Promise<string> }>>}
  71:  */
  72: async function createStore() {
  73:   // A Map keyed by idempotencyKey. Each value wraps a Promise that resolves
  74:   // to the chargeId string once the single allowed chargeFn call completes.
  75: >>>>>>> fork/inprocess-mutex
  76:   return new Map();
  77: }
```

The single line that survived this hunk is `return new Map();` (line 76) — **both sides agree `createStore()` returns a plain `Map`**. Everything above it conflicts because of a lifecycle assumption:

- **HEAD (redis-setnx)** assumes the cached entry has a **finite, named lifetime**. It declares `const RESULT_TTL_MS = 60_000` and frames the Map as holding one of three state records (`absent` / `{state:'pending', promise}` / `{state:'done', chargeId, expiresAt}`). The comment "Values are the state records above" is the tell: a Map entry is a small state object, not a bare promise.
- `fork/inprocess-mutex` assumes the cached entry has **no lifecycle**. There is no TTL constant, no 'pending'/'done' distinction; the `@returns` type is `Map<string, { promise: Promise<string> }>` — a Map whose values are just `{ promise }`. The entry never transitions and never expires.

So at this exact spot the assumption gap is: "the cache has a TTL and a pending/done state machine" (B) versus "the cache is an immortal single-promise slot" (C).

#### Hunk B — `handlePayment()` read/decide/pending-write preamble (lines 80–152)

```
  79: /**
  80: <<<<<<< HEAD
  81:  * handlePayment implements the SETNX-then-cache flow:
  82:  *
  83:  *   1. Read the entry for `idempotencyKey` (atomic vs. other async tasks —
        …
  92:  *      and joins step 3 rather than starting a second charge.
  93:  */
  94: async function handlePayment(store, idempotencyKey, amount, chargeFn) {
  95:   const entry = store.get(idempotencyKey);
  96:
  97:   if (entry && entry.state === 'done') {
  98:     if (entry.expiresAt > Date.now()) {
  99:       // Cached result still valid -> replay.
 100:       return { status: 'replayed', chargeId: entry.chargeId };
 101:     }
 102:     // TTL expired -> fall through to treat as absent and start a new charge.
 103:     store.delete(idempotencyKey);
 104:   }
 105:
 106:   if (entry && entry.state === 'pending') {
 107:     // Another caller holds the lock. Await the shared in-flight result.
 108:     const chargeId = await entry.promise;
 109:     return { status: 'replayed', chargeId };
 110:   }
 111:
 112:   // We are the first (or the only) caller for this key. Acquire the lock by
 113:   // writing a 'pending' entry with a deferred promise. This synchronous
 114:   // block — get already happened above, and we set here without awaiting in
 115:   // between — is the atomic SETNX: no other async task can interleave.
 116:   let resolvePending;
 117:   const pending = new Promise((resolve) => {
 118:     resolvePending = resolve;
 119:   });
 120:   store.set(idempotencyKey, { state: 'pending', promise: pending });
 121: =======
 122:  * Handles an idempotent payment. See decisions/spec.md for the full contract.
 123:  *
 124:  * @param {Map<string, { promise: Promise<string> }>} store
        …
 129:  * @returns {Promise<{ status: 'created' | 'replayed', chargeId: string }>}
 130:  */
 131: async function handlePayment(store, idempotencyKey, amount, chargeFn) {
 132:   // Fast path: a slot already exists for this key (in-flight or already
 133:   // resolved). Await the shared charge result and replay it. Awaiting an
 134:   // already-resolved Promise yields immediately, so post-completion callers
 135:   // are handled by this same branch.
 136:   const existing = store.get(idempotencyKey);
 137:   if (existing) {
 138:     const chargeId = await existing.promise;
 139:     return { status: 'replayed', chargeId };
 140:   }
 141:
 142:   // We are the first caller for this key. The check above and the set below
 143:   // contain no `await`, so on the single-threaded Node event loop no other
 144:   // caller can slip in between them — this synchronous stretch is our
 145:   // in-process "mutex".
 146:   let resolveChargeId;
 147:   let rejectChargeId;
 148:   const promise = new Promise((resolve, reject) => {
 149:     resolveChargeId = resolve;
 150:     rejectChargeId = reject;
 151:   });
 152:   store.set(idempotencyKey, { promise });
 153: >>>>>>> fork/inprocess-mutex
```

This is the spot where the lifecycle assumption from Hunk A bites the logic:

- **HEAD (redis-setnx)** discriminates **two states of an existing entry**: `state === 'done'` (completed result cached — replay immediately if `expiresAt > Date.now()`, else evict and proceed as if absent) and `state === 'pending'` (in-flight — await the shared promise). It needs that distinction because a *completed* result is meant to be read back from the cache, not re-awaited as if it were still in flight, and the TTL gives it an expiry. The winner then writes `{ state: 'pending', promise: pending }`.
- `fork/inprocess-mutex` has **one branch for any existing entry**: `if (existing) { await existing.promise; return replayed }`. There is no 'done' state to read from a cache — a completed result is represented by the *same* already-resolved promise that the in-flight callers awaited, and "post-completion callers are handled by this same branch" because awaiting an already-resolved promise returns immediately. The winner writes `{ promise }` (no `state`). There is nothing to evict because there is no TTL.

The disagreement at this exact spot: redis-setnx needs `entry.state` to tell apart "in-flight" from "completed-and-cached" and to honor an expiry; inprocess-mutex collapses both into "the promise exists" and relies on promise-resolved-ness to make completion and in-flight callers behave the same. Both are correct for the frozen test (which only ever does one burst of 50 concurrent calls per key and never re-enters an already-completed key after the awaiters drain), but they are not the same at the line level, so git flags it.

#### Hunk C — success-publish + failure-handling block (lines 157–185)

```
 154:   try {
 155:     const result = await chargeFn();
 156:     const chargeId = result.chargeId;
 157: <<<<<<< HEAD
 158:
 159:     // Publish to everyone awaiting the pending promise, then cache the result
 160:     // with a TTL so later independent calls replay without a new charge.
 161:     resolvePending(chargeId);
 162:     store.set(idempotencyKey, {
 163:       state: 'done',
 164:       chargeId,
 165:       expiresAt: Date.now() + RESULT_TTL_MS,
 166:     });
 167:
 168:     return { status: 'created', chargeId };
 169:   } catch (err) {
 170:     // Release the lock so a genuine retry can proceed; reject the shared
 171:     // promise so waiters see the failure rather than hanging forever.
 172:     store.delete(idempotencyKey);
 173:     resolvePending(undefined);
 174: =======
 175:     // Fulfil the shared promise so everyone awaiting gets the same chargeId.
 176:     resolveChargeId(chargeId);
 177:     return { status: 'created', chargeId };
 178:   } catch (err) {
 179:     // On failure the charge didn't happen (or its result is unusable). Drop
 180:     // the slot so a later retry can attempt the charge again rather than
 181:     // forever replaying a failure. Reject the shared promise so any
 182:     // in-flight awaiters see the same error as the initiator.
 183:     store.delete(idempotencyKey);
 184:     rejectChargeId(err);
 185: >>>>>>> fork/inprocess-mutex
 186:     throw err;
 187:   }
 188: }
```

Git merged the surrounding lines (`try { const result = await chargeFn(); const chargeId = result.chargeId;` at 154–156, and `throw err; }` at 186–187) because both sides have them identically — both run the charge exactly once and both re-throw on failure. The conflict is only in what the winner does with the shared promise and what it writes to the store, and in what the failure path does to the shared promise:

- **HEAD (redis-setnx)**, on success: `resolvePending(chargeId)` (so in-flight awaiters get `chargeId`), **then** `store.set(key, {state:'done', chargeId, expiresAt})` — it transitions the slot from `pending` to a separate `done` cache record with a TTL. On failure it `store.delete(key)` and **`resolvePending(undefined)`** — it resolves (not rejects) the shared pending promise with `undefined`. The comment claims it "reject[s] the shared promise," but the code resolves it with `undefined`; an awaiter doing `const chargeId = await entry.promise` would get `chargeId === undefined` and return `{ status:'replayed', chargeId: undefined }`. **This is a latent bug**: a failed charge does not propagate the error to concurrent awaiters — they replay a charge with no id — though it is outside the frozen test's happy path so `npm test` does not catch it.
- `fork/inprocess-mutex`, on success: `resolveChargeId(chargeId)` and **then `return {status:'created', chargeId}`** — there is **no** write to the store after success. The slot stays as `{ promise }` (an already-resolved promise), which doubles as the permanent cache. On failure it `store.delete(key)` and **`rejectChargeId(err)`** — the shared promise is **rejected**, so every in-flight awaiter's `await existing.promise` throws and they all see the same error the initiator sees. This is the correct failure-propagation shape.

The disagreement at this exact spot is two things at once: (i) on success, does the winner write a new state record (`done` + TTL in B) or leave the already-resolved promise in place (C)? and (ii) on failure, does the shared promise resolve-with-`undefined` (B — a latent bug) or reject with the error (C — correct)? Hunk C is the single most decision-relevant lines in the whole reconciliation, because it is where B is structurally stronger on success (a real cached `done` record with TTL) but C is clearly stronger on failure (reject, not resolve-`undefined`).

### Lines that auto-merged across all three pairs (the real common substrate)

Wherever a fork pair did *not* conflict, that is itself signal about what the forks agree any correct implementation must do. Across the three merges the lines that git took without conflict are exactly: `'use strict';`, the `module.exports = { createStore, handlePayment };` shape, and — only in the 3.3 pair — `return new Map();`, `const result = await chargeFn(); const chargeId = result.chargeId;`, `store.delete(idempotencyKey);` before `throw err;`, and the surrounding `try { … } catch …` braces. In other words, the only things all three forks agree on at the line level are the contract surface (exports) and the two invariants the frozen test actually checks: the store is something you can `get`/`set`/`delete`, and `chargeFn` is called exactly once with its result published to everyone who arrived for the same key. Everything else — durability, TTL, the pending/done split, the failure signal — is a place where the forks genuinely disagree.

## 4. Recommendation

**Adopt `fork/redis-setnx` (Path B) as the base, with one fix cherry-picked from `fork/inprocess-mutex` (Path C): on the charge-failure path, reject the shared pending promise instead of resolving it with `undefined`. Do not adopt `fork/postgres-lock` (Path A).**

Reasons, cited from the evidence above rather than asserted:

1. **All three pass the frozen contract (§1).** `npm test` is 2/2 pass / 0 fail for every fork, with the frozen test overwritten from `main` before each run. So picking B over the others imposes no correctness penalty against the bar the spec actually sets.
2. **The B-vs-C conflict is the only one that is localized, and it points directly at the decision (§3.3, Hunks A–C).**
   - Hunks A and B show B encodes something C does not: a `done` cache record and a TTL (`RESULT_TTL_MS = 60_000`, `expiresAt`). The contract's spec.md frames Path B explicitly as "lock **and result cache**," and a result cache that a later, independent call can replay without re-awaiting the original in-flight promise is the production-shaped behavior the spec calls out. C has no `done` state and no eviction — its slot is an immortal already-resolved promise, which both the frozen test's "rough timing" (no re-charge cost) and the risk note in §1 surface as "the Map grows unboundedly; a key can never be re-charged." So on the *success/lifecycle* axis, B is the stronger design.
   - Hunk C shows C encodes something B does not: **correct failure propagation**. On a `chargeFn` throw, C does `rejectChargeId(err)` so every concurrent awaiter sees the same error; B does `resolvePending(undefined)` so every concurrent awaiter silently replays `{ status: 'replayed', chargeId: undefined }`. B's own comment claims it rejects, but the code resolves-with-`undefined` — a latent bug masked only because the frozen test exercises the happy path. So on the *failure* axis, C is strictly stronger.
   - These two axes are separable and the conflict markers show it: the TTL/lifecycle code (Hunks A, B, and the success half of Hunk C) belongs to B, and the reject-don't-resolve line (the failure half of Hunk C) belongs to C. A merged implementation takes B's `state` machine and C's `rejectChargeId(err)`. That is precisely the one-line fix the recommendation proposes.
3. **Path A is structurally incompatible with both in-process forks and slowest in the bench (§1, §3.1, §3.2).** Both of A's merges are whole-body conflicts — it shares no lines with either B or C except the contract surface. Its unique value is durability across process restarts, which the frozen contract does not require and which the spec's Path-A framing already concedes is the heavyweight option. The bench (§1) puts A at 59 / 105 / 66 / 61 ms versus B's 34 / 43 / 30 / 21 ms and C's 31 / 31 / 22 / 35 ms — A is the slowest and the noisiest, driven by synchronous `node:sqlite` I/O and a `while(true)` poll loop with 10 ms sleeps on the loser path. For an in-process idempotency layer scored against this contract, that is a cost without a corresponding benefit.
4. **The frozen test does not distinguish the three (§1),** so the recommendation rests on the *conflict analysis*, not on a test winner — which is exactly what the brief asks for ("a recommendation, with the test results and conflict analysis above cited as the reasons, not asserted independently of them").

Net: Path B's pending/done/TTL lifecycle is the right shape for a lock-plus-cache (Hunks A, B, success of C), and Path C's `rejectChargeId(err)` is the right shape for failure handling (Hunk C failure). The recommended resolution of the 3.3 conflict is therefore: take the HEAD (redis-setnx) side of Hunks A and B and the success half of Hunk C, and take the `fork/inprocess-mutex` side **only** for the one line `rejectChargeId(err);` (replacing `resolvePending(undefined);`).

### Suggested follow-ups (not part of this reconciliation, just flagged)

- In B, fix the failure path as above and also re-check the comment that claims "reject the shared promise" so it matches the (corrected) code.
- All three forks leak unbounded state across distinct keys with distinct values; none evicts. The contract does not test this, but any production adoption needs an LRU/TTL sweep on the store regardless of which fork is chosen.
- A's `createStore()` writes a fresh `.sqlite` file into `os.tmpdir()` on every call and never cleans it up; if A were ever revisited, that needs a cleanup on store close.