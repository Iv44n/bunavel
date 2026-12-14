# 14 · Microservices over TCP

Two apps: a cats microservice that answers messages over plain TCP (`Bun.listen`, no broker), and an
HTTP shelter API that calls it through a `ClientProxy`. `send()` is request/response (create, list,
find), `emit()` is a fire-and-forget event (adoptions). Both sides import the same patterns and zod
schemas, and an exception filter turns the service's errors into HTTP status codes.

## Run it

```sh
bun src/service.ts     # the cats service on TCP port CATS_PORT (default 3001)
bun src/main.ts        # the HTTP API on PORT (default 3000), calling CATS_HOST:CATS_PORT
bun test               # starts the service on a free port and drives the API with request(app)
```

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

$ curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"","age":3}'
{"statusCode":400,"message":"Validation failed","issues":[{"in":"body","path":"name","message":"Too small: expected string to have >=1 characters"}]}
```

With the service stopped, the API answers 503:

```sh
$ curl localhost:3000/cats
{"statusCode":503,"message":"The cats service is unavailable"}
```

## Where to look

- `src/cats/cats.controller.ts`: `@MessagePattern()` and `@EventPattern()` handlers, with schemas.
- `src/service.ts`: `Bunavel.createMicroservice()` with `Transport.TCP`.
- `src/shelter/shelter.module.ts` and `shelter.service.ts`: `ClientsModule`, `injectClient()`,
  `send()` and `emit()`.
- `src/shelter/filters/rpc-error.filter.ts`: `RpcException`, `RpcConnectionError` and
  `RpcTimeoutError` mapped to HTTP answers.
- `src/config/cats-transport.ts`: the server and client options, in one place.

Docs: [Microservices overview](/docs/microservices/overview), [TCP](/docs/microservices/tcp).
