# Forks

Turn an ambiguous technical decision into three real, independent implementations
and a literal `git diff` of where they disagree — built entirely with
[Agent Orchestrator](https://aoagents.dev).

## What this is

Most "AI decision support" is an agent giving you an opinion in prose. Forks does
something different: given one decision with several candidate approaches, it
spawns one AO agent session per approach — in its own isolated git worktree, on
a different harness, blind to the others — and lets each one fully implement its
approach against a shared, frozen, objective test. A final Judge session then runs
a real `git merge` between the resulting branches and reports on the actual
conflicting lines: not a comparison table a human wrote after the fact, but the
literal byproduct of three agents honestly doing the work.

For this build, the decision is: **how should a payment endpoint be made
idempotent?** Three approaches were forked:

| Path | Approach | Harness |
|---|---|---|
| `fork/postgres-lock` | Durable store, unique-constraint semantics | `<agent used>` |
| `fork/redis-setnx` | In-memory keyed lock with TTL (Redis-style) | `<agent used>` |
| `fork/inprocess-mutex` | Naive in-process mutex | `<agent used>` |

See [`decisions/spec.md`](decisions/spec.md) for the full contract and acceptance
criteria, and [`REPORT.md`](REPORT.md) for the reconciled result.

## How to run it

No external services and no `npm install` required — the whole thing runs on
Node's built-in test runner.

```bash
npm test          # runs the frozen acceptance test against whatever is currently
                   # in src/payments/idempotency.js
npm run bench      # rough timing for the current implementation
```

To reproduce the full fork-and-reconcile pipeline yourself, see
[`decisions/spec.md`](decisions/spec.md) for the contract and check out any of
the three `fork/*` branches to see that path's implementation in isolation:

```bash
git checkout fork/postgres-lock -- src/payments/idempotency.js
npm test
git checkout main -- src/payments/idempotency.js
```

## What was built with AO

- Each of the three implementations above was built end-to-end by its own AO
  worker session, in its own isolated worktree and branch, spawned with
  `ao spawn --kind worker --agent <harness> --branch fork/<name>`.
- The reconciliation — the real `git merge` conflict extraction, the per-branch
  test run, and `REPORT.md` — was produced by a fourth AO worker session, also
  running in its own isolated worktree.
- `<add: link to your AO Kanban board screenshot/recording, and anything else
  specific to your run>`

## Demo

- Video: `<link>`
- Live/deployed link, if any: `<link>`

## Team

`<names>`
