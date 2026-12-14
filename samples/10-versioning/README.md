# 10 · Versioning

One controller serving several versions of `GET /cats` side by side: version 1 returns names, versions
2 and 3 return objects in an envelope, `GET /cats/:id` is `VERSION_NEUTRAL`, and `/health` is
unversioned. The same app runs under each versioning type: URI (`/v2/cats`), a header
(`X-API-Version: 2`), the `Accept` media type (`application/json;v=2`), or a custom extractor that
accepts a preference list and a leading `v`.

## Run it

```sh
bun src/main.ts                         # URI versioning, PORT defaults to 3000
VERSIONING=header bun src/main.ts       # or media-type, custom; anything else fails at start
bun test
```

## Try it

URI versioning (the default) prints its route table at boot:

```text
┌───┬────────┬───────────┬──────────────────┬─────────┐
│   │ method │ path      │ controller       │ handler │
├───┼────────┼───────────┼──────────────────┼─────────┤
│ 0 │ GET    │ /v1/cats  │ CatsController   │ listV1  │
│ 1 │ GET    │ /v2/cats  │ CatsController   │ listV2  │
│ 2 │ GET    │ /v3/cats  │ CatsController   │ listV2  │
│ 3 │ GET    │ /cats/:id │ CatsController   │ findOne │
│ 4 │ GET    │ /health   │ HealthController │ check   │
└───┴────────┴───────────┴──────────────────┴─────────┘
```

```sh
$ curl localhost:3000/v1/cats
["Tom","Kitty","Felix"]
$ curl localhost:3000/v2/cats
{"version":"2","data":[{"id":1,"name":"Tom","breed":"Tabby"},{"id":2,"name":"Kitty","breed":"Siamese"},{"id":3,"name":"Felix","breed":"Tuxedo"}]}
$ curl localhost:3000/cats/1
{"id":1,"name":"Tom","breed":"Tabby"}
$ curl localhost:3000/v9/cats
{"statusCode":404,"message":"Not Found"}
```

With `VERSIONING=header` (no header means the default version, 1):

```sh
$ curl localhost:3000/cats
["Tom","Kitty","Felix"]
$ curl -H 'x-api-version: 3' localhost:3000/cats
{"version":"3","data":[{"id":1,"name":"Tom","breed":"Tabby"},{"id":2,"name":"Kitty","breed":"Siamese"},{"id":3,"name":"Felix","breed":"Tuxedo"}]}
```

With `VERSIONING=media-type`:

```sh
$ curl -H 'accept: application/json;v=2' localhost:3000/cats
{"version":"2","data":[{"id":1,"name":"Tom","breed":"Tabby"},{"id":2,"name":"Kitty","breed":"Siamese"},{"id":3,"name":"Felix","breed":"Tuxedo"}]}
```

With `VERSIONING=custom` (version 7 has no handler, so the next preference answers):

```sh
$ curl -H 'x-api-version: 7, v3' localhost:3000/cats
{"version":"3","data":[{"id":1,"name":"Tom","breed":"Tabby"},{"id":2,"name":"Kitty","breed":"Siamese"},{"id":3,"name":"Felix","breed":"Tuxedo"}]}
```

## What to look at

- `src/cats/cats.controller.ts`: `@Controller({ path, version })`, `@Version([...])` on a method,
  `VERSION_NEUTRAL`, and `ctx.route.version` in the handler.
- `src/app.setup.ts`: the four `app.enableVersioning()` configurations, with `defaultVersion`.
- `test/versioning.e2e.test.ts`: each type, plus what happens to a version nobody serves.

## Docs

- [Versioning](/docs/http/versioning)
