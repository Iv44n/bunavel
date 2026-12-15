# 47 · Webhooks

A shop that sends signed webhooks to its partners and receives them from its payment provider.
Shipping an order calls `Webhooks.dispatch(tx, ...)` in the same transaction as the update, so the
`order.shipped` webhook goes out (through the transactional outbox) only if the update commits.
Partners subscribe endpoints and read their delivery log. Incoming `payment.succeeded` webhooks are
checked by `@VerifyWebhook('payments')` (signature, replay window, duplicates) and processed once
with `processInTransaction()`, which also dispatches `order.paid` in the same commit.

## Run it

Start Postgres (or set `DATABASE_URL`; the default is
`postgres://bunavel:bunavel@localhost:5432/bunavel`, and a SQLite URL works too), then:

```sh
bun src/main.ts    # the shop, on PORT (default 3000)
bun test           # SQLite in memory; with TEST_PG_URL also Postgres, in its own
                   # sample_47_webhooks_<pid> database, dropped afterwards
```

Two scripts play the other sides: `scripts/partner-receiver.ts` is a partner's server on port 4747
that prints what it receives and checks the signature and timestamp, and `scripts/send-payment.ts`
posts a signed payment webhook.

Outside production the shop lets partners subscribe `http://localhost` URLs and uses a sample
payments secret. In production the SSRF policy refuses local URLs, and boot fails unless
`PAYMENTS_WEBHOOK_SECRET` and `WEBHOOK_KEYS` (32-byte keys that seal endpoint secrets at rest,
e.g. `openssl rand -base64 32`) are set.

## Try it

The output below is from a real run, unedited.

A partner subscribes. The secret is returned once; the partner verifies signatures with it. A
cloud metadata address is refused when saved:

```sh
$ curl -X POST localhost:3000/partners/acme/endpoints -H 'content-type: application/json' \
    -d '{"url":"http://localhost:4747/hooks","eventTypes":["*"]}'
{"id":"ep_01a274ed35b770608738b28574ff2876","url":"http://localhost:4747/hooks","eventTypes":["*"],"secret":"whsec_woNzn2UxgUTImQaJC3bO1cceJBhldkKUzakcYFKFdRM="}

$ curl -X POST localhost:3000/partners/acme/endpoints -H 'content-type: application/json' \
    -d '{"url":"http://169.254.169.254/latest","eventTypes":["order.shipped"]}'
{"statusCode":400,"message":"webhook endpoint URL refused: its address is blocked (metadata-or-reserved)"}

$ PARTNER_SECRET='whsec_woNzn2UxgUTImQaJC3bO1cceJBhldkKUzakcYFKFdRM=' bun scripts/partner-receiver.ts
Partner receiver on http://localhost:4747/hooks
```

Place and ship an order. Shipping it twice is refused, and the rolled-back transaction sends
nothing:

```sh
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' -d '{"partnerId":"acme","item":"Kettle"}'
{"id":"ord_01a274ed-39e2-773b-9ea9-70ea9ed9fefa","partnerId":"acme","item":"Kettle","status":"placed","paymentId":null}

$ curl -X POST localhost:3000/orders/ord_01a274ed-39e2-773b-9ea9-70ea9ed9fefa/ship
{"id":"ord_01a274ed-39e2-773b-9ea9-70ea9ed9fefa","partnerId":"acme","item":"Kettle","status":"shipped","paymentId":null}

$ curl -X POST localhost:3000/orders/ord_01a274ed-39e2-773b-9ea9-70ea9ed9fefa/ship
{"statusCode":409,"message":"Order ord_01a274ed-39e2-773b-9ea9-70ea9ed9fefa has already shipped"}
```

The payment provider reports a payment for a second order, and retries the same webhook-id. The
copy is answered with an empty 200 without running the handler:

```sh
$ curl -X POST localhost:3000/orders -H 'content-type: application/json' -d '{"partnerId":"acme","item":"Teapot"}'
{"id":"ord_01a274ed-3a11-7752-aefb-f947d2e67d2a","partnerId":"acme","item":"Teapot","status":"placed","paymentId":null}

$ bun scripts/send-payment.ts ord_01a274ed-3a11-7752-aefb-f947d2e67d2a evt_demo_1
webhook-id evt_demo_1: 200
$ bun scripts/send-payment.ts ord_01a274ed-3a11-7752-aefb-f947d2e67d2a evt_demo_1
webhook-id evt_demo_1: 200

$ curl localhost:3000/orders/ord_01a274ed-3a11-7752-aefb-f947d2e67d2a
{"id":"ord_01a274ed-3a11-7752-aefb-f947d2e67d2a","partnerId":"acme","item":"Teapot","status":"paid","paymentId":"pay_e67d2a"}
```

The partner's server received both webhooks, each signed with its secret:

```
POST /hooks id=msg_01a274ed39f973d6ac25918d0915ee7f signed=true
{"type":"order.shipped","timestamp":"2026-12-14T14:20:33.658Z","data":{"id":"ord_01a274ed-39e2-773b-9ea9-70ea9ed9fefa","partnerId":"acme","item":"Kettle","status":"shipped","paymentId":null}}
POST /hooks id=msg_01a274ed3a45767ca420d9a6ceb7fd86 signed=true
{"type":"order.paid","timestamp":"2026-12-14T14:20:33.733Z","data":{"id":"ord_01a274ed-3a11-7752-aefb-f947d2e67d2a","partnerId":"acme","item":"Teapot","status":"paid","paymentId":"pay_e67d2a"}}
```

And the delivery log shows them:

```sh
$ curl localhost:3000/partners/acme/deliveries
[{"id":"dlv_01a274ed3a49737095317795865088ca","messageId":"msg_01a274ed3a45767ca420d9a6ceb7fd86","endpointId":"ep_01a274ed35b770608738b28574ff2876","tenant":"acme","type":"order.paid","status":"succeeded","attempts":1,"lastStatusCode":204,"createdAt":"2026-12-14T14:20:33.736Z","updatedAt":"2026-12-14T14:20:33.739Z","completedAt":"2026-12-14T14:20:33.739Z"},{"id":"dlv_01a274ed3a017541993982a25c625a69","messageId":"msg_01a274ed39f973d6ac25918d0915ee7f","endpointId":"ep_01a274ed35b770608738b28574ff2876","tenant":"acme","type":"order.shipped","status":"succeeded","attempts":1,"lastStatusCode":204,"createdAt":"2026-12-14T14:20:33.664Z","updatedAt":"2026-12-14T14:20:33.670Z","completedAt":"2026-12-14T14:20:33.670Z"}]
```

A delivery that fails is retried with backoff (8 attempts, from 5s), and
`POST /partners/:tenant/deliveries/:id/retry` replays one at once with the same webhook-id and
body; the tests show both, along with a rolled-back dispatch that is never sent and tenant scoping.

## Where to look

- `src/config/webhooks.config.ts`: event types, the SQL store, encryption keys, retries, the
  development destination policy and the `payments` receiver.
- `src/orders/orders.service.ts`: `dispatch(tx, ...)` inside `sql.begin()`, then `notify()`.
- `src/payments/payment-webhooks.controller.ts`: `@VerifyWebhook`, `incomingWebhook(ctx)` and
  `processInTransaction()`.
- `src/partners/partners.controller.ts`: `WebhookEndpoints` and `WebhookDeliveries`, scoped by
  tenant. The tenant comes from the path here; a real app takes it from the authenticated user.
- `test/shop-suite.ts`: a `FakeWebhookReceiver` on a local port as the partner, and `signWebhook()`
  as the payment provider.

Docs: [Webhooks](/docs/http/webhooks), [Deliveries](/docs/http/webhooks/deliveries),
[Receiving](/docs/http/webhooks/receiving), [Security](/docs/http/webhooks/security),
[Testing](/docs/http/webhooks/testing), [Transactional outbox](/docs/reliability/transactional-outbox).
