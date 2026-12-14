# 19 · Microservices over Kafka

A cats microservice that consumes Kafka topics, and an HTTP shelter API that calls it through a
`ClientProxy`. Each pattern is a topic: `send()` produces a request and the reply comes back on
`<topic>.reply`, `emit()` produces an event. Instances of the service in one consumer group share
the topics' partitions, and each record is committed once its handler is done (at-least-once
delivery). Apart from `src/config/cats-transport.ts`, the pattern names and the boot-time
`connect()` in `shelter.service.ts`, the code is the same as the TCP sample.

## Run it

The transport runs on `@platformatic/kafka` (`bun add @platformatic/kafka`). Start a broker on
`localhost:9092`, or set `KAFKA_BROKERS` (comma-separated), then:

```sh
bun src/service.ts     # the cats service, in consumer group sample-19-cats-server
bun src/main.ts        # the HTTP API on PORT (default 3000)
TEST_KAFKA_BROKERS=localhost:9092 bun test   # the e2e tests skip without TEST_KAFKA_BROKERS
```

The transport is registered by `import 'bunavel/microservices/kafka'`, in
`src/config/cats-transport.ts`, which both apps load. Topics are created on first use (the broker's
auto-creation). The transport appends `-server` / `-client` to each `groupId`, so the groups are
`sample-19-cats-server` and `sample-19-shelter-client`. The e2e test deletes its topics and groups
before and after it runs.

An event whose handler fails is retried in place with a backoff; after `run.maxRetries` (3) it goes
to the dead-letter topic `sample-19.cats.adopted.dead` and is committed, so one bad record can't hold
its partition forever.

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

## Where to look

- `src/config/cats-transport.ts`: `Transport.KAFKA` options: brokers, consumer groups, retries
  with a dead-letter topic, and `subscribeToResponseOf`, the reply topics the client subscribes to
  when it connects.
- `src/shelter/shelter.service.ts`: `connect()` at boot (so the first request doesn't wait for a
  group rebalance), `send()` and `emit()`.
- `src/cats/cats.patterns.ts`: Kafka patterns are strings, since each is a topic name.
- `src/cats/cats.controller.ts`: the handlers, the same on every transport.

Docs: [Kafka transport](/docs/microservices/kafka), [Microservices overview](/docs/microservices/overview).
