# CRUD REST API with MongoDB

A product catalog on MongoDB through `bunavel/mongoose`: create, list, get, update and delete
products. The list pages through results and filters by category, tag, price range, stock and a
name search, with a choice of sort. Products are a class with `@Schema()` and `@Prop()`, the
service gets its model with `@InjectModel()`, zod schemas validate every body, id and query
string, a unique index on the SKU answers 409 through an error mapper, and the API has an OpenAPI
document and health checks.

The step-by-step tutorial is at [/docs/tutorials/crud-mongodb](/docs/tutorials/crud-mongodb).

The API has no authentication: anyone who can reach it can write. Put the writes behind a guard
(see the JWT tutorial) before exposing it. In production, build indexes as a deploy step and pass
`autoIndex: false` rather than letting `Model.init()` build them at boot.

## Run it

```sh
cp .env.example .env   # MONGO_URL, if MongoDB isn't on localhost:27017
bun run start:dev      # http://localhost:3000, API reference at /docs
```

| Variable    | Default                             |
| ----------- | ----------------------------------- |
| `PORT`      | `3000`                              |
| `MONGO_URL` | `mongodb://localhost:27017/catalog` |

## Test it

```sh
TEST_MONGO_URL=mongodb://localhost:27017 bun test
```

The e2e tests use a database of their own (`tutorial_crud_mongodb_<random>`) and drop it at the end.
Without `TEST_MONGO_URL` they skip, and the unit tests of the query parsing and filters still run.

## Try it

```sh
curl -X POST localhost:3000/products -H 'content-type: application/json' \
  -d '{"name":"Wireless Earbuds","sku":"aud-1","price":7900,"category":"Audio","tags":["wireless"],"stock":8}'
```

```json
{
  "id": "6b1ffb8a0088d182621f6275",
  "name": "Wireless Earbuds",
  "sku": "AUD-1",
  "description": "",
  "price": 7900,
  "category": "audio",
  "tags": ["wireless"],
  "stock": 8,
  "createdAt": "2026-12-14T14:22:02.133Z",
  "updatedAt": "2026-12-14T14:22:02.133Z"
}
```

```sh
curl "localhost:3000/products?category=audio&inStock=true&sort=-price"
curl "localhost:3000/products?minPrice=1000&maxPrice=2000&sort=price"
curl -X PATCH localhost:3000/products/6b1ffb8a0088d182621f6275 -H 'content-type: application/json' -d '{"price":6900}'
curl -X DELETE localhost:3000/products/6b1ffb8a0088d182621f6275
```

A taken SKU and an invalid id:

```json
{"statusCode":409,"message":"This sku is already taken"}
{"statusCode":400,"message":"Validation failed","issues":[{"in":"params","path":"id","message":"Invalid id"}]}
```

The `Dockerfile` copies `bun.lock`, which a project created with `bunavel new` has. This copy lives
in the bunavel repository, whose one lockfile is at the root: in a standalone copy, run `bun install`
once to create it.

## Docs

- [MongoDB](/docs/data/mongodb)
- [Validation](/docs/overview/validation)
- [Error mapping](/docs/http/error-mapping)
- [OpenAPI](/docs/openapi/introduction)
- [Health checks](/docs/reliability/health-checks)
