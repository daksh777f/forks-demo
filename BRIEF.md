# Your assignment: Path A — durable store, unique-constraint semantics

Read `decisions/spec.md` at the repo root first — it has the full contract and
acceptance criteria. Do not look for or open any file under a `briefs/` folder;
if one exists in this worktree, ignore it — it isn't part of your task.

## Your approach

Implement `createStore()` and `handlePayment()` in `src/payments/idempotency.js`
using a durable-storage pattern: treat `idempotencyKey` as governed by a
uniqueness constraint (or an equivalent atomic check) in a persistent store, so
that only one caller can ever "win" and create the record, and every other
concurrent caller reliably reads back the committed result instead of racing.

A file-backed SQLite database (e.g. `node:sqlite` if available in your Node
version, or `better-sqlite3` if you need to install it) is a good fit and is
representative of the real-world pattern. If neither is convenient, a
file-backed JSON store with an explicit atomic-write/lock step is an acceptable
substitute — the point is durability + a real uniqueness guarantee, not the
specific storage engine.

## Constraints

- Do not modify `test/idempotency.spec.js`.
- No real external Postgres server, no Docker. Keep storage self-contained
  within this worktree (a local SQLite file or equivalent is fine).
- Keep your implementation inside `src/payments/idempotency.js`. You may add
  supporting files under `src/payments/` if you genuinely need them.
- Run `npm test` yourself before you consider this done — it must pass.
- Commit your changes on this branch when finished. You do not need to open a
  pull request.
