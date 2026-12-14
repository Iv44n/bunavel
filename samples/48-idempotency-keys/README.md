# 48 · Idempotency keys

A payments API whose unsafe routes are safe to retry. `@Idempotent()` reads the `Idempotency-Key`
header: the first request runs and its response is stored, a retry with the same key gets that
response back (`Idempotent-Replayed: true`) without charging again, the same key with a different
body is refused with a 422, and a duplicate that arrives while the first is still running gets a
409, or waits for the first and replays it. Keys live in process memory, or in Redis when
`REDIS_URL` is set, so every instance shares them.

## Run it

```sh
bun src/main.ts                                  # keys in memory
REDIS_URL=redis://localhost:6379 bun src/main.ts # keys in Redis
bun test                                         # memory store tests; the Redis ones skip
TEST_REDIS_URL=redis://localhost:6379 bun test   # both
```

`PORT` defaults to 3000; in production `REDIS_URL` is required (memory keys are per process, so a
retry landing on another instance would charge again). The simulated card processor takes 200 ms per call, which leaves time to
send a duplicate while the first request runs. The Redis tests prefix their keys with
`sample_48_idempotency:<run id>:` and delete them afterwards.

## Try it

`Date` headers are left out of the `-i` output below.

```sh
$ curl -i -X POST localhost:3000/payments -H 'content-type: application/json' \
    -H 'Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"' \
    -d '{"customer":"ada","amount":1500,"currency":"EUR"}'
HTTP/1.1 201 Created
Content-Type: application/json;charset=utf-8
Content-Length: 123

{"id":"pay_01a274ea-b892-7386-8951-8de9f450448a","customer":"ada","amount":1500,"currency":"EUR","refunded":0,"refunds":[]}

# The same request again: the stored response, and no second charge
$ curl -i -X POST localhost:3000/payments -H 'content-type: application/json' \
    -H 'Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"' \
    -d '{"customer":"ada","amount":1500,"currency":"EUR"}'
HTTP/1.1 201 Created
Content-Type: application/json;charset=utf-8
idempotent-replayed: true
Content-Length: 123

{"id":"pay_01a274ea-b892-7386-8951-8de9f450448a","customer":"ada","amount":1500,"currency":"EUR","refunded":0,"refunds":[]}

# The same key with another amount
$ curl -X POST localhost:3000/payments -H 'content-type: application/json' \
    -H 'Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"' \
    -d '{"customer":"ada","amount":9900,"currency":"EUR"}'
{"type":"about:blank","title":"Idempotency-Key is already used","status":422,"detail":"This Idempotency-Key was used with a different request; use a new key.","statusCode":422,"message":"This Idempotency-Key was used with a different request; use a new key."}

# No key on a route that requires one
$ curl -X POST localhost:3000/payments -H 'content-type: application/json' \
    -d '{"customer":"ada","amount":1500,"currency":"EUR"}'
{"type":"about:blank","title":"Idempotency-Key is missing","status":400,"detail":"This operation is idempotent and requires the Idempotency-Key header.","statusCode":400,"message":"This operation is idempotent and requires the Idempotency-Key header."}

# A duplicate sent while the first is still being charged: 409, and the first completes
$ curl -X POST localhost:3000/payments -H 'content-type: application/json' -H 'Idempotency-Key: k2' \
    -d '{"customer":"ada","amount":1500,"currency":"EUR"}' & sleep 0.05
$ curl -X POST localhost:3000/payments -H 'content-type: application/json' -H 'Idempotency-Key: k2' \
    -d '{"customer":"ada","amount":1500,"currency":"EUR"}'
{"type":"about:blank","title":"A request is outstanding for this Idempotency-Key","status":409,"detail":"A request with this Idempotency-Key is still being processed; retry later.","statusCode":409,"message":"A request with this Idempotency-Key is still being processed; retry later."}
{"id":"pay_01a274ea-b993-70fc-9f41-f2a938e985d6","customer":"ada","amount":1500,"currency":"EUR","refunded":0,"refunds":[]}
```

Refunds use `inFlight: { wait: 2000 }`: the duplicate waits for the first and gets its response
instead of a 409. A client error is stored too, so a repeat gets the same 400:

```sh
$ curl -X POST localhost:3000/payments/pay_01a274ea-b892-7386-8951-8de9f450448a/refunds -H 'content-type: application/json' \
    -H 'Idempotency-Key: r1' -d '{"amount":500}' & sleep 0.05
$ curl -i -X POST localhost:3000/payments/pay_01a274ea-b892-7386-8951-8de9f450448a/refunds -H 'content-type: application/json' \
    -H 'Idempotency-Key: r1' -d '{"amount":500}'
{"id":"re_01a274ea-cd9e-748b-a4e8-2f3a5d828e19","amount":500}
HTTP/1.1 201 Created
Content-Type: application/json;charset=utf-8
idempotent-replayed: true
Content-Length: 61

{"id":"re_01a274ea-cd9e-748b-a4e8-2f3a5d828e19","amount":500}

$ curl localhost:3000/payments/pay_01a274ea-b892-7386-8951-8de9f450448a
{"id":"pay_01a274ea-b892-7386-8951-8de9f450448a","customer":"ada","amount":1500,"currency":"EUR","refunded":500,"refunds":[{"id":"re_01a274ea-cd9e-748b-a4e8-2f3a5d828e19","amount":500}]}

$ curl -X POST localhost:3000/payments/pay_01a274ea-b892-7386-8951-8de9f450448a/refunds -H 'content-type: application/json' \
    -H 'Idempotency-Key: r2' -d '{"amount":5000}'
{"statusCode":400,"message":"Refund of 5000 exceeds the 1000 left"}
$ curl -i -X POST localhost:3000/payments/pay_01a274ea-b892-7386-8951-8de9f450448a/refunds -H 'content-type: application/json' \
    -H 'Idempotency-Key: r2' -d '{"amount":5000}'
HTTP/1.1 400 Bad Request
Content-Type: application/json;charset=utf-8
idempotent-replayed: true
Content-Length: 67

{"statusCode":400,"message":"Refund of 5000 exceeds the 1000 left"}
```

A refund's amount is reserved before the processor call, so two different refunds sent at once
can't exceed the payment either.

## Where to look

- `src/payments/payments.controller.ts`: `@Idempotent({ required: true })` and `inFlight`.
- `src/app.module.ts`: `IdempotencyModule.forRoot()` with `memoryStore()` or `redisStore()`.
- `test/payments.suite.ts`: replay, mismatch, in-flight duplicates, run against both stores.

Docs: [Idempotency keys](/docs/reliability/idempotency-keys), [Redis](/docs/application/redis).
