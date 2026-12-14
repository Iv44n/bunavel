# 15 · gRPC

A hero service defined in a `.proto` file and served over gRPC, plus an HTTP API that calls it through
a typed `ClientGrpc`. It shows the three method shapes: unary (`FindOne`), server streaming (`List`)
and bidirectional streaming (`Shout`), and an exception filter that turns gRPC status codes into HTTP
answers. The transport runs on `@grpc/grpc-js` and `@grpc/proto-loader`.

## Run it

```sh
bun add @grpc/grpc-js @grpc/proto-loader   # already in this repo's root package.json
bun src/service.ts     # the gRPC service on HERO_GRPC_URL (default localhost:5000)
bun src/main.ts        # the HTTP API on PORT (default 3000), calling HERO_GRPC_URL
bun test               # starts the service on a free port and drives the API with request(app)
```

The transport is registered by `import 'bunavel/microservices/grpc'`, in
`src/config/hero-transport.ts`, which both apps load.

## Try it

```sh
$ curl localhost:3000/heroes/1
{"id":1,"name":"Ada","power":"analysis"}

$ curl localhost:3000/heroes/9
{"statusCode":404,"message":"Hero 9 not found"}

$ curl 'localhost:3000/heroes?limit=2'
[{"id":1,"name":"Ada","power":"analysis"},{"id":2,"name":"Grace","power":"compilation"}]

$ curl -X POST localhost:3000/heroes/shout -H 'content-type: application/json' -d '{"lines":["hello","world"]}'
{"lines":["HELLO!","WORLD!"]}
```

With the service stopped, the call fails with UNAVAILABLE and the API answers 503:

```sh
$ curl localhost:3000/heroes/1
{"statusCode":503,"message":"The hero service is unavailable"}
```

## Where to look

- `src/heroes/hero.proto`: the service definition.
- `src/heroes/heroes.controller.ts`: `@GrpcMethod()` for unary and server-streaming methods,
  `@GrpcStreamMethod()` for the bidirectional one, and `RpcException({ code: status.NOT_FOUND })`.
- `src/api/heroes-client.service.ts` and `src/api/interfaces/hero-service.interface.ts`:
  `getService<T>()` on a `ClientGrpc`, awaiting unary calls and iterating streamed ones.
- `src/api/filters/grpc-error.filter.ts`: gRPC status codes mapped to HTTP status codes.

Docs: [gRPC](/docs/microservices/grpc), [Microservices overview](/docs/microservices/overview).
