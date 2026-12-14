# 30 · GraphQL over Prisma

A code-first GraphQL API backed by Postgres through `bunavel/prisma`. Resolvers read through repositories
that query the client injected with `@InjectPrisma()`, which joins the transaction of a
`@Transactional()` caller; both `Cat.owner` and `Owner.cats` are batched with loaders (one `in (...)` query per
level), `adoptCat` runs its three writes in one `@Transactional()` transaction, and `prismaErrors()` from
`bunavel/prisma` (registered in `src/common/prisma-errors.ts`) turns Prisma's `P2002`, `P2025` and `P2003` (a
foreign key naming a missing row) into `CONFLICT`, `NOT_FOUND` and `UNPROCESSABLE_ENTITY`. A concurrent adoption of the same cat answers `CONFLICT`.
Postgres says which side of a foreign key failed only in its message, so the `UNPROCESSABLE_ENTITY` answer needs a
server whose messages are in English (`lc_messages`); others answer `CONFLICT`. These answers are expected, so the
mapper logs them with `console.debug` instead of the default warning.

The Prisma schema is [prisma/schema.prisma](./prisma/schema.prisma); its client is generated into
`src/generated/prisma` (gitignored). The tables live in their own Postgres schema,
`sample_30_graphql_prisma`.

## Run it

```sh
bun run prisma:generate   # once, and after changing prisma/schema.prisma
DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun run db:setup   # tables + seed data
DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun src/main.ts
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel` and `DATABASE_SCHEMA` to
`sample_30_graphql_prisma`. `db:setup` stands in for migrations, which stay with the Prisma CLI.

The tests need Postgres and skip without it:

```sh
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

## Try it

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"{ owners { name catCount cats { name } } }"}'
```

```json
{
  "data": {
    "owners": [
      { "name": "Ada", "catCount": 2, "cats": [{ "name": "Tom" }, { "name": "Mittens" }] },
      { "name": "Grace", "catCount": 1, "cats": [{ "name": "Felix" }] }
    ]
  }
}
```

Adopt a cat; both owners' counts change in the same transaction:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { adoptCat(catId: 1, ownerId: 2) { name owner { name catCount } } }"}'
```

```json
{ "data": { "adoptCat": { "name": "Tom", "owner": { "name": "Grace", "catCount": 2 } } } }
```

An adoption by a missing owner fails and rolls back, and a duplicate owner name conflicts:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { adoptCat(catId: 2, ownerId: 9) { name } }"}'
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { createOwner(name: \"Ada\") { id } }"}'
```

```json
{"errors":[{"message":"Related record not found","locations":[{"line":1,"column":12}],"path":["adoptCat"],"extensions":{"code":"UNPROCESSABLE_ENTITY","status":422}}],"data":null}
{"errors":[{"message":"Already exists","locations":[{"line":1,"column":12}],"path":["createOwner"],"extensions":{"code":"CONFLICT","status":409}}],"data":null}
```

## Docs

- [Prisma](/docs/data/prisma)
- [Resolvers](/docs/graphql/resolvers)
- [Loaders](/docs/graphql/loaders)
- [Error mapping](/docs/http/error-mapping)
