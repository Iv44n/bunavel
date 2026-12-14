# Payments with webhooks

The [e-commerce backend](../ecommerce) with payments. An order waits for payment; `POST
/orders/:id/payment` creates the payment with the provider (idempotently) and answers its checkout
URL; the provider's signed webhook marks the order paid or cancels it. The webhook route uses
`@VerifyWebhook()` from `bunavel/webhooks`: Standard Webhooks signatures, a 5-minute replay window,
and deduplication by webhook id, recorded in the same transaction as the order change through
`processInTransaction()`.

The fake provider (`FakePaymentGateway`, with a public webhook secret) needs an explicit opt-in:
`PAYMENTS_FAKE=1`, or `NODE_ENV=development` or `test` (`bun test` sets it). Otherwise the app
refuses to start without `PAYMENTS_WEBHOOK_SECRET`, `PAYMENTS_API_URL` and `PAYMENTS_API_KEY`, and
production never runs the fake. A payment that succeeds for an order that is no longer open (failed
first, cancelled, or expired by the every-minute `OrderExpiryTask` after 30 minutes) is flagged
`refund_due` and logged as an error.

The tutorial: [Payments with webhooks](/docs/tutorials/payments-webhooks)
(`docs/content/docs/tutorials/payments-webhooks.mdx`).

## Run

```sh
cp .env.example .env   # set a real STAFF_PASSWORD; it keeps PAYMENTS_FAKE=1 for development
bun src/main.ts
```

## Try it

```sh
# After checking out a cart as in the e-commerce example (order 1, total 2999 cents):
curl -X POST localhost:3000/orders/1/payment -H "authorization: Bearer $TOKEN"
# {"orderId":1,"providerPaymentId":"pay_01a275266f1070c1b0db431dadf82069","amountCents":2999,"currency":"USD","status":"pending","checkoutUrl":"https://pay.example.test/pay_01a275266f1070c1b0db431dadf82069"}

curl -i -X POST localhost:3000/webhooks/payments -H 'content-type: application/json' \
  -d '{"type":"payment.succeeded","data":{"paymentId":"pay_01a275266f1070c1b0db431dadf82069","amount":2999,"currency":"USD"}}'
# HTTP/1.1 401 Unauthorized
# {"statusCode":401,"message":"Webhook signature verification failed"}

# Play the provider: sign the event with the webhook secret and post it.
bun scripts/simulate-payment.ts pay_01a275266f1070c1b0db431dadf82069 2999
# msg_01a275266f5877c0816063dfe3b91c5c -> 204

curl localhost:3000/orders/1 -H "authorization: Bearer $TOKEN"
# {"id":1,"userId":2,"status":"paid",...,"paidAt":"2026-12-14T15:...Z",...}
```

## Test

```sh
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

The webhook tests sign events locally with `signWebhook()` from `bunavel/webhooks/testing`:
redeliveries, simultaneous copies, old timestamps, wrong secrets, tampered bodies, failed payments,
late events, wrong amounts, unknown payments, refunds due and expired orders. Databases are named
`example_payments_<file>_<pid>`. Without `TEST_PG_URL` only the unit tests run (configuration,
the HTTP gateway against a local `Bun.serve()`, money).

## Docker

`Dockerfile` builds the bundle into an `oven/bun` image with `bun install --frozen-lockfile`, so
it needs a `bun.lock`. This folder has none (it runs from the bunavel workspace); in your own copy,
run `bun install` once to create it.
