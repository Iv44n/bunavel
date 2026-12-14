# 17 · Microservices over NATS

A cats microservice that takes its messages from NATS subjects, and an HTTP shelter API that calls it
through a `ClientProxy`. Each pattern is a subject: `send()` publishes a request with a reply subject
of its own, `emit()` is a plain publish. The service joins a queue group, so several instances share
the work. Apart from `src/config/cats-transport.ts` and the pattern names, the code is the same as
the TCP sample: only the transport changes.

## Run it

The transport runs on the official client, `@nats-io/transport-node` (`bun add @nats-io/transport-node`).
Start a NATS server on `localhost:4222`, or set `NATS_URL`, then:

```sh
bun src/service.ts     # the cats service, in queue group sample-17-cats
bun src/main.ts        # the HTTP API on PORT (default 3000)
TEST_NATS_URL=nats://localhost:4222 bun test   # the e2e tests skip without TEST_NATS_URL
```

The transport is registered by `import 'bunavel/microservices/nats'`, in
`src/config/cats-transport.ts`, which both apps load. The subjects carry a `sample-17.` prefix, since
every app on one NATS server shares its subjects.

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

With no service running, NATS answers a request with "no responders" at once, and the API returns
503 without waiting for the timeout:

```sh
$ curl localhost:3000/cats
{"statusCode":503,"message":"The cats service is unavailable"}
```

Start `bun src/service.ts` twice and the queue group sends each request to one of the two. (The cats
live in each instance's memory, so a real service would keep them in a shared store.)

## Where to look

- `src/config/cats-transport.ts`: `Transport.NATS` options: `queue` on the service, `confirm` on the
  client (so `emit()` resolves once the server has the event).
- `src/cats/cats.controller.ts`: the handlers, the same on every transport.
- `src/shelter/shelter.service.ts`: `send()` and `emit()` through `injectClient()`.

Docs: [NATS transport](/docs/microservices/nats), [Microservices overview](/docs/microservices/overview).
