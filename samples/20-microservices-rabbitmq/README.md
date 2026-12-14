# 20 · Microservices over RabbitMQ

A cats microservice that consumes a durable RabbitMQ queue, and an HTTP shelter API that calls it
through a `ClientProxy`. `send()` publishes a request with a direct reply-to and waits for the reply,
`emit()` publishes an event and resolves once the broker confirmed it. The service consumes with
`noAck: false` and each handler calls `ctx.ack()` when it is done; a message whose handler throws
before that stays unacknowledged until the channel closes, and the broker then delivers it again. Apart from `src/config/cats-transport.ts` and the acknowledgements in
`cats.controller.ts`, the code is the same as the TCP sample.

## Run it

The transport runs on `amqplib` and `amqp-connection-manager` (`bun add amqplib amqp-connection-manager`).
Start RabbitMQ on `localhost:5672`, or set `RMQ_URL`, then:

```sh
bun src/service.ts     # the cats service, consuming queue sample-20-cats
bun src/main.ts        # the HTTP API on PORT (default 3000)
TEST_RMQ_URL=amqp://guest:guest@localhost:5672 bun test   # the e2e tests skip without TEST_RMQ_URL
```

The transport is registered by `import 'bunavel/microservices/rmq'`, in
`src/config/cats-transport.ts`, which both apps load. The e2e test deletes the queue before and after
it runs.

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

The queue holds messages while no service consumes it. With the service stopped, an adoption is
still accepted (the broker has the event, and the service handles it when it comes back), while a
request waits in the queue until the client's timeout and the API answers 504. Requests carry an
AMQP `expiration` equal to that timeout, so the broker drops an unanswered request when the caller
gives up, and a returning service doesn't run it for no one:

```sh
$ curl -X POST localhost:3000/cats/1/adoptions -H 'content-type: application/json' -d '{"adopter":"Bob"}'
{"accepted":true}

$ curl localhost:3000/cats
{"statusCode":504,"message":"The cats service did not answer in time"}
```

## Where to look

- `src/config/cats-transport.ts`: `Transport.RMQ` options: the queue, `durable`, `noAck: false`,
  `prefetchCount` and `persistent` messages.
- `src/cats/cats.controller.ts`: each handler acknowledges its message through `RmqContext`.
- `src/shelter/shelter.service.ts`: `send()` with an `RmqRecordBuilder` record that sets the
  request's `expiration`, and `emit()`.

Docs: [RabbitMQ transport](/docs/microservices/rabbitmq), [Microservices overview](/docs/microservices/overview).
