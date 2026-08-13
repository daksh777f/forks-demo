\# Forks — Reconciliation Report



\## 1. Decision



The engineering decision was how to make a payment endpoint idempotent when the

same `Idempotency-Key` is received concurrently or repeatedly.



Three independent implementations were produced in isolated branches:



| Path | Approach | Branch |

|---|---|---|

| A | Durable store with unique-constraint semantics | `fork/postgres-lock` |

| B | Redis-style keyed lock with TTL | `fork/redis-setnx` |

| C | Naive in-process mutex | `fork/inprocess-mutex` |



The implementations were created independently before the extended evaluation

was introduced.



\---



\## 2. Original Frozen Contract



The original contract required:



\- `chargeFn` is called at most once per unique idempotency key.

\- The first successful caller receives `{ status: 'created', chargeId }`.

\- Subsequent callers receive `{ status: 'replayed', chargeId }`.

\- Different idempotency keys represent independent charges.

\- 50 concurrent identical requests must result in exactly one real charge.



All three implementations passed the original frozen acceptance test.



\---



\## 3. Why an Extended Evaluation Was Added



The original acceptance test strongly exercised the happy path but did not fully

exercise failure behavior.



A payment idempotency mechanism also needs sensible behavior when the underlying

charge fails.



The extended evaluation therefore tested five additional properties:



| Test | Property |

|---|---|

| E1 | Sequential replay returns the original charge ID |

| E2 | Concurrent charge failure executes once and propagates to all waiters |

| E3 | A failed charge can be retried successfully |

| E4 | Independent keys can execute concurrently |

| E5 | A replay ignores a changed retry amount and returns the original result |



The same evaluator was run against all three independent implementations.



\---



\# 4. Extended Evaluation Results



| Test | Path A | Path B | Path C |

|---|---:|---:|---:|

| E1 — sequential replay | PASS | PASS | PASS |

| E2 — concurrent failure propagation | FAIL | FAIL | PASS |

| E3 — retry after failure | PASS | PASS | PASS\* |

| E4 — independent keys | PASS | PASS | PASS |

| E5 — changed amount replay | PASS | PASS | PASS |

| \*\*Behavioral assertions\*\* | \*\*4/5\*\* | \*\*4/5\*\* | \*\*5/5\*\*\* |



`\*` Path C passed all five behavioral assertions, but Node reported an

unhandled rejection after E3 completed. This is treated as a failure-path

correctness concern rather than ignored.



\---



\# 5. Path A — Durable Store / Unique Constraint



\## Approach



Path A uses SQLite with an idempotency table whose key is the primary key.



The flow is approximately:



1\. Insert a `PENDING` record.

2\. The unique constraint determines which caller wins.

3\. The winner executes the charge.

4\. The completed charge ID is stored.

5\. Other callers wait for the committed result.

6\. A failed attempt deletes the pending record so a later retry can proceed.



\## Strengths



\- Durable state.

\- Explicit persisted idempotency records.

\- Natural fit for multiple processes sharing the same database.

\- Strong storage-level uniqueness semantics.

\- Correct replay behavior on the successful path.



\## Extended-test weakness



E2 exposed a failure race.



When the winning charge fails, the implementation deletes the pending record.

Another caller can then observe that the record is gone and retry the payment.



As a result, under concurrent failure the charge function can execute multiple

times.



Observed behavior:



```text

expected charge calls: 1

actual charge calls:   10

