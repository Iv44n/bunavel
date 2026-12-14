# 44-logging

A cats API that logs through `LoggerModule` from `bunavel/logger`. `CatsService` gets a logger
with `@InjectLogger()` and an `audit` child logger with bindings of its own. Every line logged
during a request carries the request id, which is reused from `x-request-id` and echoed back. A
guard adds the caller's id to the rest of the request's lines with `assign()`. Each request ends
with an access line (`/health` is skipped), and secrets are redacted by key, by path and inside
message text. `PUT /admin/log-level` changes the level at runtime; it is guarded by an admin
token.

Docs: [Logging](/docs/application/logging) (`docs/content/docs/application/logging.mdx`).

## Run

```sh
bun src/main.ts                  # pretty lines (development)
LOG_FORMAT=json bun src/main.ts  # one JSON object per line
LOG_LEVEL=debug bun src/main.ts  # debug lines too
```

`PORT` defaults to 3000. `ADMIN_TOKEN` is the token `/admin/log-level` expects in `x-admin-token`.
Outside production it defaults to `dev-admin-token`; with `NODE_ENV=production` the app refuses to
start without it. `DATABASE_URL` is only logged at startup, to show redaction.

## Try it

```sh
curl -i -X POST localhost:3000/cats -H 'content-type: application/json' \
  -H 'x-request-id: req-1' -d '{"name":"Tom","age":3}'
# HTTP/1.1 201 Created
# x-request-id: req-1
# {"id":1,"name":"Tom","age":3}

curl localhost:3000/cats/1 -H 'x-user: u-42'
# {"id":1,"name":"Tom","age":3}

curl localhost:3000/cats/9
# {"statusCode":404,"message":"Cat 9 not found"}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' \
  -d '{"adopter":{"name":"Ann","phone":"+44 7700 900123"},"paymentToken":"tok_123456"}'
# {"id":1,"name":"Tom","age":3,"adoptedBy":"Ann","requestId":"01a274d5-2d9a-7000-8796-1191f2a25e28"}

curl localhost:3000/health
# {"status":"ok"}

curl -X PUT localhost:3000/admin/log-level -H 'content-type: application/json' -d '{"level":"debug"}'
# {"statusCode":401,"message":"Invalid admin token"}

curl -X PUT localhost:3000/admin/log-level -H 'content-type: application/json' \
  -H 'x-admin-token: dev-admin-token' -d '{"level":"debug"}'
# {"level":"debug"}
```

What the app printed in development (pretty; this run used `PORT=3444`):

```text
14:54:29.095 INFO  [CatsService] using database postgres://[redacted]@localhost:5432/cats service=cats
14:54:29.102 INFO  [bootstrap] sample-44-logging listening service=cats url=http://localhost:3444/
14:54:30.571 INFO  [CatsService] cat created requestId=req-1 service=cats catId=1 name=Tom
14:54:30.572 INFO  [http] POST /cats 201 3.02ms requestId=req-1 service=cats method=POST path=/cats status=201 durationMs=3.02 userAgent=curl/8.7.1
14:54:30.584 INFO  [http] GET /cats/1 200 0.47ms requestId=01a274d5-6037-7000-a2bc-71944018b158 service=cats userId=u-42 method=GET path=/cats/1 route=/cats/:id status=200 durationMs=0.47 userAgent=curl/8.7.1
```

And with `LOG_FORMAT=json`, from the 404 on (shortened to the interesting lines):

```json
{"time":"2026-12-14T13:54:17.615Z","level":"warn","context":"http","msg":"GET /cats/9 404 0.4ms","requestId":"01a274d5-2d8e-7000-9b6a-a1f7f4d8f043","service":"cats","method":"GET","path":"/cats/9","route":"/cats/:id","status":404,"durationMs":0.4,"userAgent":"curl/8.7.1"}
{"time":"2026-12-14T13:54:17.628Z","level":"info","context":"audit","msg":"cat adopted","requestId":"01a274d5-2d9a-7000-8796-1191f2a25e28","service":"cats","channel":"adoptions","catId":1,"adopter":{"name":"Ann","phone":"[redacted]"},"paymentToken":"[redacted]"}
{"time":"2026-12-14T13:54:17.627Z","level":"info","context":"http","msg":"POST /cats/1/adopt 200 1.07ms","requestId":"01a274d5-2d9a-7000-8796-1191f2a25e28","service":"cats","method":"POST","path":"/cats/1/adopt","route":"/cats/:id/adopt","status":200,"durationMs":1.07,"userAgent":"curl/8.7.1"}
{"time":"2026-12-14T13:54:17.660Z","level":"debug","context":"CatsService","msg":"cat not found","requestId":"01a274d5-2dbb-7000-a8da-e727ee05f49c","service":"cats","catId":9}
```

Things to notice:

- `service=cats` comes from `base`. The `audit` lines carry the child's context and `channel`.
- `userId` appears only on the request that sent `x-user`, the access line included. The header
  is only a log field here; a real app takes the id from the authenticated user.
- The 404 access line is a `warn`. `cat not found` is a `debug` line, written only after the level
  was raised to `debug`.
- `paymentToken` is censored by its key, `adopter.phone` by the `redact` path, and the database
  password inside the startup message by the text rules.
- `/health` has no access line.

## Test

```sh
bun test
```

No service needed. The e2e test boots the app with `testLoggerOptions()` (nothing printed, level
`trace`) and checks the captured records with `captureLogs()`: contexts, base fields, request ids
(incoming and generated), access lines and their levels, assigned fields, redaction, the skipped
health check, the admin guard and the runtime level change. The unit tests collect the JSON
written during `onModuleInit` (the database URL comes in through the `DATABASE_URL` token, not the
environment), and use `createTestLogger()` for a standalone logger.
