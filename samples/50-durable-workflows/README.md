# 50 · Durable workflows

An orders API whose fulfilment is a durable workflow: reserve stock, charge the card (retried, with
an idempotency key), wait up to two days for a reviewer's signal, sleep through a cool-off window,
then ship. The workflow's state lives in the app's own Postgres through `Bun.sql`, so it survives
restarts with no workflow server. A rejected, unreviewed, declined or cancelled order runs the
compensations of the steps that finished: the refund, then the stock release.

## Run it

Start Postgres on `localhost:5432` (user, password and database `bunavel`), or set `DATABASE_URL`, then:

```sh
bun src/main.ts       # the API on PORT (default 3000), with a workflow worker in the same process
bun test              # the workflow tests run in memory; the HTTP e2e tests need TEST_PG_URL
TEST_PG_URL=postgres://postgres@localhost:5432/postgres bun test
```

The e2e tests create a `sample_50_workflows_<pid>` database on that server and drop it afterwards. The
workflow tables (`bunavel_workflow_instances`, `bunavel_workflow_journal`, ...) are created at boot outside
production.

## Try it

The card `flaky` fails its first charge attempt, so the step is retried after a backoff:

```sh
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' \
    -d '{"item":"widget","quantity":2,"amount":1999,"card":"flaky"}'
{"id":1,"workflowId":"order-1"}

$ curl localhost:3000/orders/1        # waiting out the retry's backoff
{"id":1,"status":"suspended","stage":null,"receipt":null,"error":null}

$ curl localhost:3000/orders/1        # charged, now waiting for the reviewer
{"id":1,"status":"suspended","stage":{"stage":"awaiting-approval"},"receipt":null,"error":null}

$ curl -X POST localhost:3000/orders/1/approval -H 'content-type: application/json' -d '{"approved":true}'
{"accepted":true}

$ curl localhost:3000/orders/1        # a durable 10 s sleep before shipping
{"id":1,"status":"suspended","stage":{"stage":"cooling-off"},"receipt":null,"error":null}

$ curl localhost:3000/orders/1
{"id":1,"status":"completed","stage":{"stage":"shipped"},"receipt":{"orderId":1,"chargeId":"ch_1_1","trackingNumber":"TRK-1-WIDGET"},"error":null}
```

A rejection fails the workflow, and the refund and stock release run. A declined card isn't retried:

```sh
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' -d '{"item":"gadget","quantity":1,"amount":500}'
{"id":2,"workflowId":"order-2"}

$ curl -X POST localhost:3000/orders/2/approval -H 'content-type: application/json' -d '{"approved":false}'
{"accepted":true}

$ curl localhost:3000/orders/2
{"id":2,"status":"failed","stage":{"stage":"awaiting-approval"},"receipt":null,"error":"rejected by the reviewer"}

$ curl -X POST localhost:3000/orders -H 'content-type: application/json' \
    -d '{"item":"gadget","quantity":1,"amount":500,"card":"declined"}'
{"id":3,"workflowId":"order-3"}

$ curl localhost:3000/orders/3
{"id":3,"status":"failed","stage":null,"receipt":null,"error":"step \"charge\" failed after 1 attempt(s): card declined"}
```

Stop the app while an order waits for its review or sleeps, start it again, and the order carries on
from where it was: finished steps aren't run again.

## Where to look

- `src/orders/fulfil-order.workflow.ts`: steps with `retry`, `retryIf`, `timeout` and `compensate`,
  `waitForAny` over a signal and a timer, `sleep`, `commit` and `setStatus`.
- `src/orders/orders.service.ts`: `start()` inside the transaction that inserts the order, `signal()`
  with a dedup id, `cancel()` and `getStatus()`.
- `test/fulfil-order.workflow.test.ts`: the workflow on the in-memory store with a
  `ManualWorkflowClock` and `WorkflowWorker.drain()`.
- `test/orders.e2e.test.ts`: the real `AppModule` on Postgres, with the database and workflow modules
  swapped by `overrideModule()`.

Docs: [Durable workflows](/docs/reliability/workflows),
[Waits, signals and children](/docs/reliability/workflows/waits),
[Compensation and determinism](/docs/reliability/workflows/compensation),
[Running workflows](/docs/reliability/workflows/operations).
