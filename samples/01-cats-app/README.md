# 01 · Cats app

The canonical bunavel app: a `CatsModule` with a controller, a service and zod DTOs that validate and
transform the body, params and query. Requests pass through a logging middleware, an authentication
guard, a roles guard driven by a `@Roles()` metadata decorator, a timing interceptor and an exception
filter that adds the path and a timestamp to every HTTP error.

## Run it

```sh
bun src/main.ts            # PORT defaults to 3000
bun test                   # unit + e2e tests, no port opened
```

Two demo tokens are built in: `admin-token` (role `admin`) and `user-token` (role `user`). Reading cats
is public, `GET /cats/me` needs any token, and creating and deleting need the `admin` role. The guard
sets `ctx.user`, typed app-wide by augmenting `Register` in `src/common/interfaces/user.interface.ts`.

## Try it

```sh
$ curl -i -X POST localhost:3000/cats -H 'authorization: Bearer admin-token' \
    -H 'content-type: application/json' -d '{"name":"Tom","age":3,"breed":"Tabby"}'
HTTP/1.1 201 Created
Location: /cats/1
Content-Type: application/json;charset=utf-8
x-response-time: 3.20ms

{"id":1,"name":"Tom","age":3,"breed":"Tabby"}

$ curl localhost:3000/cats
[{"id":1,"name":"Tom","age":3,"breed":"Tabby"}]

$ curl localhost:3000/cats/me -H 'authorization: Bearer user-token'
{"user":"Bob","roles":["user"]}

$ curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{}'
{"statusCode":401,"message":"A valid bearer token is required","path":"/cats","timestamp":"2026-12-14T13:28:43.769Z"}

$ curl -X DELETE localhost:3000/cats/1 -H 'authorization: Bearer user-token'
{"statusCode":403,"message":"Forbidden","path":"/cats/1","timestamp":"2026-12-14T13:28:43.779Z"}

$ curl localhost:3000/cats/abc
{"statusCode":400,"message":"Validation failed","issues":[{"in":"params","path":"id","message":"Invalid input: expected number, received NaN"}],"path":"/cats/abc","timestamp":"2026-12-14T13:28:43.798Z"}
```

The server log shows the middleware wrapping each request and the interceptor timing the handler
(a request rejected by a guard or by validation never reaches the handler):

```text
--> POST /cats
[handler] POST /cats 3.20ms
<-- POST /cats 201
--> DELETE /cats/1
<-- DELETE /cats/1 403
```

## Layout

```text
src/
├── main.ts
├── app.module.ts                       # applies LoggerMiddleware to CatsController
├── cats/
│   ├── cats.module.ts
│   ├── cats.controller.ts              # guards, interceptor and filter bound here
│   ├── cats.service.ts
│   ├── dto/                            # zod schemas: CreateCatDto, CatParams, ListCatsQuery
│   └── interfaces/cat.interface.ts
└── common/
    ├── decorators/                     # @Roles(), @Public() (SetMetadata)
    ├── guards/                         # AuthGuard, RolesGuard
    ├── interceptors/logging.interceptor.ts
    ├── filters/http-exception.filter.ts
    ├── middleware/logger.middleware.ts
    └── interfaces/user.interface.ts    # User type + Register augmentation for ctx.user
```

## Docs

- [First steps](/docs/overview/first-steps), [Controllers](/docs/overview/controllers),
  [Providers](/docs/overview/providers), [Modules](/docs/overview/modules)
- [Middleware](/docs/overview/middleware), [Guards](/docs/overview/guards),
  [Interceptors](/docs/overview/interceptors), [Exception filters](/docs/overview/exception-filters)
- [Validation](/docs/overview/validation), [Custom decorators](/docs/overview/custom-decorators),
  [Testing](/docs/fundamentals/testing)
