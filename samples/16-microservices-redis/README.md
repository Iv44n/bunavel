# 16 · Microservices over Redis

A cats microservice that takes its messages from Redis pub/sub (on Bun's own `RedisClient`, nothing
to install), and an HTTP shelter API that calls it through a `ClientProxy`. `send()` publishes a
request on the pattern's channel and waits for the reply on `<channel>.reply`; `emit()` publishes an
event. Apart from `src/config/cats-transport.ts` and the pattern names, the code is the same as the
TCP sample: only the transport changes.

## Run it

Start Redis (or Valkey) on `localhost:6379`, or set `REDIS_URL`, then:

```sh
bun src/service.ts     # the cats service, subscribed on REDIS_URL
bun src/main.ts        # the HTTP API on PORT (default 3000)
TEST_REDIS_URL=redis://localhost:6379 bun test   # the e2e tests skip without TEST_REDIS_URL
```

The transport is registered by `import 'bunavel/microservices/redis'`, in
`src/config/cats-transport.ts`, which both apps load. The patterns carry a `sample-16.` prefix,
since every app on one Redis shares its channels.

## Try it

```sh
$ curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
{"id":1,"name":"Tom","age":3,"adoptedBy":null}

$ curl localhost:3000/cats
[{"id":1,"name":"Tom","age":3,"adoptedBy":null}]

$ curl localhost:3000/cats/7
{"statusCode":404,"message":"Cat 7 not found"}

$ curl -X POST localhost:3000/cats/1/adoptions -H 'content-type: application/json' -d '{"adopter":"Ada"}'
{"accepted":true}

$ curl localhost:3000/cats/1
{"id":1,"name":"Tom","age":3,"adoptedBy":"Ada"}
```

Pub/sub delivers each message to every subscribed service, and a request sent while no service is
subscribed is lost (the call fails at its timeout, here a 504). For a work queue that holds requests
until a service takes them, see the transport's `streams` option.

## Where to look

- `src/config/cats-transport.ts`: `Transport.REDIS` options for the service and the client.
- `src/cats/cats.controller.ts`: the handlers, the same on every transport.
- `src/shelter/shelter.service.ts`: `send()` and `emit()` through `injectClient()`.

Docs: [Redis transport](/docs/microservices/redis), [Microservices overview](/docs/microservices/overview).
