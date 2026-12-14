# 11 · OpenAPI

An OpenAPI 3.1 document built from the cats routes with `bunavel/openapi`. The zod schemas on each route
give the parameters and request bodies, `.meta({ id })` turns a schema into a named component, response
decorators describe what each route returns, and the guard on the write routes becomes a bearer
security requirement with `401`/`403` responses. `OpenApiModule.setup()` serves the document at
`/openapi.json` and a Scalar reference page at `/docs`; `src/generate-openapi.ts` writes it to a file.

## Run it

```sh
bun src/main.ts                         # PORT defaults to 3000; open http://localhost:3000/docs
bun src/generate-openapi.ts openapi.json
bun test
```

Writes need `Authorization: Bearer secret` (set `API_TOKEN` to change it).

## Try it

```sh
$ curl -s localhost:3000/openapi.json | jq -c '.paths | map_values(map_values({operationId, security, responses: (.responses | keys)}))'
{"/cats":{"get":{"operationId":"CatsController_list","security":null,"responses":["200","400"]},"post":{"operationId":"CatsController_create","security":[{"bearer":[]}],"responses":["201","400","401","403"]}},"/cats/{id}":{"get":{"operationId":"CatsController_find","security":null,"responses":["200","400","404"]},"delete":{"operationId":"CatsController_remove","security":[{"bearer":[]}],"responses":["204","400","401","403","404"]}}}

$ curl -s localhost:3000/openapi.json | jq -c '.components.schemas.Cat'
{"type":"object","properties":{"id":{"type":"integer","minimum":-9007199254740991,"maximum":9007199254740991,"description":"Cat id"},"name":{"type":"string"},"age":{"type":"integer","minimum":0,"maximum":9007199254740991},"breed":{"type":"string","enum":["Tabby","Siamese","Persian","Other"]}},"required":["id","name","age","breed"],"additionalProperties":false,"description":"A cat in the shelter"}

$ curl -i localhost:3000/docs
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8

<!doctype html>
...
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1"></script>
<script>
Scalar.createApiReference('#app', { url: "/openapi.json" });
</script>
...

$ curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Kitty","age":1}'
{"statusCode":401,"message":"Unauthorized"}
$ curl -X POST localhost:3000/cats -H 'authorization: Bearer secret' \
    -H 'content-type: application/json' -d '{"name":"Kitty","age":1}'
{"id":2,"name":"Kitty","age":1,"breed":"Other"}
```

`GET /cats/internal/stats` works but is left out of the document with `@ApiExcludeEndpoint()`.

## What to look at

- `src/cats/dto/cat.dto.ts`: schemas with `.describe()` and `.meta({ id })`.
- `src/cats/cats.controller.ts`: `@ApiTags()`, `@ApiOperation()`, `@ApiOkResponse({ type, isArray })`,
  `@ApiCreatedResponse()`, `@ApiNotFoundResponse()`, `@ApiExcludeEndpoint()`.
- `src/openapi.config.ts`: `info`, `tags`, `securitySchemes` and the `security` requirement for guarded
  routes, shared by `setup()` and `createDocument()`.
- `test/openapi.e2e.test.ts`: checks the served document, the docs page, and that the exported file
  equals the served document.

## Docs

- [OpenAPI introduction](/docs/openapi/introduction), [Types and parameters](/docs/openapi/types-and-parameters)
- [Operations](/docs/openapi/operations), [Security](/docs/openapi/security),
  [Decorators](/docs/openapi/decorators), [Other features](/docs/openapi/other-features)
