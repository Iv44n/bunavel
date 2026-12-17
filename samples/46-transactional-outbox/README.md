# 46 · Transactional outbox

An orders API on Postgres with `bunavel/outbox`. Placing an order writes the order row and two
outbox messages in one `sql.begin()` transaction, so they commit or roll back together. The relay
then publishes them: `order.placed` to an `@OnOutboxMessage` handler in the same app, which creates
the shipment exactly once through its inbox, and `receipt.requested` to a publisher that calls an
(in-memory) email provider, retrying through outages and dead-lettering what can't be sent.

## Run it

Start Postgres, then:

```sh
DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun src/main.ts
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel` and `PORT` to 3000.
At boot, `SchemaService` creates the app's tables (and two products: 5 books, 2 mugs), and the
outbox creates `bunavel_outbox_messages` and `bunavel_outbox_inbox` (outside production; `outboxSchemaSql()` gives
their DDL for migrations). The e2e tests create a database named `sample_46_outbox_<pid>`
and drop it afterwards; without `TEST_PG_URL` they are skipped. The publisher's unit tests need no
database.

## Try it

```sh
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' \
    -d '{"email":"ada@example.com","item":"book","quantity":1}'
{"id":"01a274d7-34dd-75cb-a3c2-d3a2a85cf6c8","email":"ada@example.com","item":"book","quantity":1,"status":"placed"}

# A moment later the local handler has created the shipment, and the receipt has been sent
$ curl localhost:3000/orders/01a274d7-34dd-75cb-a3c2-d3a2a85cf6c8
{"id":"01a274d7-34dd-75cb-a3c2-d3a2a85cf6c8","email":"ada@example.com","item":"book","quantity":1,"status":"shipping"}
$ curl localhost:3000/receipts
[{"id":"01a274d7-34df-7035-a1c0-b11ec3485eb4","orderId":"01a274d7-34dd-75cb-a3c2-d3a2a85cf6c8","email":"ada@example.com"}]

# Out of stock: the order and its messages were rolled back together
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' \
    -d '{"email":"bob@example.com","item":"mug","quantity":3}'
{"statusCode":409,"message":"Not enough mug in stock"}
$ curl localhost:3000/outbox/stats
{"pending":0,"inFlight":0,"dead":0}

# Take the email provider down: the receipt is tried 3 times, then dead-lettered
$ curl -X PUT localhost:3000/receipts/gateway -H 'content-type: application/json' -d '{"status":"down"}'
{"status":"down"}
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' \
    -d '{"email":"cy@example.com","item":"book","quantity":1}'
{"id":"01a274d7-373f-75a0-8d84-d0a3138d69c9","email":"cy@example.com","item":"book","quantity":1,"status":"placed"}
$ curl localhost:3000/outbox/dead-letters
[{"id":"01a274d7-3740-77d4-bff5-3a4842101448","topic":"receipt.requested","payload":{"orderId":"01a274d7-373f-75a0-8d84-d0a3138d69c9","email":"cy@example.com"},"reason":"exhausted","attempts":3,"lastError":"Error: mail gateway unavailable (503)"}]

# Bring it back and requeue the dead letter: the receipt goes out
$ curl -X PUT localhost:3000/receipts/gateway -H 'content-type: application/json' -d '{"status":"up"}'
{"status":"up"}
$ curl -X POST localhost:3000/outbox/dead-letters/requeue -H 'content-type: application/json' \
    -d '{"ids":["01a274d7-3740-77d4-bff5-3a4842101448"]}'
{"requeued":1}
$ curl localhost:3000/receipts
[{"id":"01a274d7-34df-7035-a1c0-b11ec3485eb4","orderId":"01a274d7-34dd-75cb-a3c2-d3a2a85cf6c8","email":"ada@example.com"},{"id":"01a274d7-3740-77d4-bff5-3a4842101448","orderId":"01a274d7-373f-75a0-8d84-d0a3138d69c9","email":"cy@example.com"}]

# An address the provider refuses is dead-lettered at once (NonRetryableMessageError)
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' \
    -d '{"email":"nobody@invalid.test","item":"book","quantity":1}'
$ curl localhost:3000/outbox/dead-letters
[{"id":"01a274d7-5ae5-724f-b72d-55cb6dfb4201","topic":"receipt.requested","payload":{"orderId":"01a274d7-5ae3-73f6-9d8b-40ce7559c929","email":"nobody@invalid.test"},"reason":"rejected","attempts":1,"lastError":"NonRetryableMessageError: nobody@invalid.test was rejected"}]
```

The retries are short here (3 attempts, 300 ms then 600 ms apart) so the sample shows them in
seconds; the defaults are 20 attempts with a backoff from 1 s up to 5 minutes. Delivery is at least
once: the provider gets the message id as its idempotency key, and the shipping handler's inbox
skips a message it already handled.

## Where to look

- `src/orders/orders.service.ts`: the order and `outbox.add(tx, [...])` in one transaction.
- `src/shipping/shipping.handler.ts`: `@OnOutboxMessage` with `ctx.processInTransaction()`.
- `src/receipts/receipt.publisher.ts`: a function publisher; `NonRetryableMessageError`.
- `src/app.module.ts`: `OutboxModule.forRootAsync()` with the publisher, retries and relay options.
- `src/outbox-admin/outbox-admin.controller.ts`: `outbox.stats()` and `OutboxDeadLetters`.

Docs: [Transactional outbox](/docs/reliability/transactional-outbox), [SQL](/docs/data/sql).
