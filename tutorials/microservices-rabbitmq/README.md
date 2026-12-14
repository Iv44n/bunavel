# Microservices with RabbitMQ

An orders API and a fulfillment worker in one bunavel monorepo, talking over RabbitMQ. The orders
API asks the worker for a shipping quote (request/reply, with an AMQP `expiration` so an unanswered
request leaves the queue when the caller gives up), then hands the order over as a persistent event.
The worker acknowledges each message itself, retries a transient failure once, and sends an order
it gives up on to a dead-letter queue, telling the orders API either way through status events.

- `apps/orders`: HTTP API plus a consumer of status events (a hybrid app).
- `apps/fulfillment`: the worker, consuming `fulfillment.quotes` and `fulfillment.orders`.
- `libs/contracts`: patterns, zod schemas and queue settings both apps import as `@app/contracts`.

The step-by-step tutorial is [Microservices with RabbitMQ](/docs/tutorials/microservices-rabbitmq).

## Run it

Start RabbitMQ on `localhost:5672` (or set `RMQ_URL`), then:

```sh
bun install
bun run start:fulfillment      # the worker
bun run start                  # the orders API on 127.0.0.1:PORT (default 3000)
bun run dead-letters           # list what is in the dead-letter queue
TEST_RMQ_URL=amqp://guest:guest@localhost:5672 bun test   # broker tests skip without TEST_RMQ_URL
```

## Try it

The orders API needs a bearer token; without `API_TOKENS`, development accepts `dev-token-ada` and
`dev-token-grace` and warns. The simulated warehouse fails `flaky-*` SKUs once and `broken-*` SKUs
always:

```sh
curl -X POST 127.0.0.1:3000/orders -H 'authorization: Bearer dev-token-ada' \
  -H 'content-type: application/json' \
  -d '{"customerEmail":"ada@example.com","items":[{"sku":"mug","quantity":2}]}'
curl 127.0.0.1:3000/orders/fdc4f30c-e47a-4fcc-a24e-1979e4924958 -H 'authorization: Bearer dev-token-ada'
```

```text
{"id":"fdc4f30c-e47a-4fcc-a24e-1979e4924958","customerId":"ada","customerEmail":"ada@example.com","items":[{"sku":"mug","quantity":2}],"quote":{"shippingCents":649,"etaDays":2},"status":"placed","trackingNumber":null,"failureReason":null,"createdAt":"2026-12-14T15:45:09.095Z"}
{"id":"fdc4f30c-e47a-4fcc-a24e-1979e4924958","customerId":"ada","customerEmail":"ada@example.com","items":[{"sku":"mug","quantity":2}],"quote":{"shippingCents":649,"etaDays":2},"status":"shipped","trackingNumber":"TRK-FDC4F30C","failureReason":null,"createdAt":"2026-12-14T15:45:09.095Z"}
```

With the worker stopped, placing an order answers `504` after the timeout, and the quote request
expires in the queue instead of waiting for the worker to come back.

Orders are kept in memory: put them in a database before you run more than one orders API instance
or restart it with orders in flight.

## Where to look

- `libs/contracts/src/rmq.ts`: the queues, the dead-letter arguments, `noAck: false`, `persistent`.
- `apps/fulfillment/src/fulfillment/fulfillment.controller.ts`: `ack()`, retry once, dead-letter,
  and requeue when the outcome can't be published.
- `apps/orders/src/orders/orders.service.ts`: `send()` with `expiration`, `emit()`.
- `test/orders-fulfillment.e2e.test.ts`: both apps against a real broker, on queues of their own.

Docs: [RabbitMQ](/docs/microservices/rabbitmq), [Workspaces](/docs/cli/workspaces),
[Microservices overview](/docs/microservices/overview).
