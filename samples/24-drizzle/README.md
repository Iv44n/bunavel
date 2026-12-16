# 24-drizzle

A cats and owners CRUD API on Postgres with `bunavel/drizzle`. Drizzle runs on `SqlModule`'s
`Bun.sql` pool (`sql: 'default'`), and the repositories query through the database they inject with
`@InjectDrizzle()`. `CatsService.adopt()` is `@Transactional()`, and the injected database joins its
transaction, so both repositories' writes land in it without passing a `tx` around, and a failed
adoption rolls both back.

It runs on drizzle-orm v1 (`1.0.0-rc.6`): `src/database/db.ts` passes `defineRelations(schema)` as
`relations`, and `db.query` takes object filters (`where: { id }`).

Docs: [Drizzle](/docs/data/drizzle) (`docs/content/docs/data/drizzle.mdx`) and
[SQL](/docs/data/sql).

## Run

```sh
DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun src/main.ts
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel`, and `PORT` to 3000.
`SchemaService` runs `src/database/schema.sql` at boot (`create table if not exists`); a real app
would generate and run migrations with drizzle-kit from `src/database/schema.ts`.

## Try it

```sh
curl -X POST localhost:3000/owners -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"id":1,"name":"Ada","catCount":0}

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
# {"id":1,"name":"Tom","age":3,"ownerId":null}

curl localhost:3000/cats
# [{"id":1,"name":"Tom","age":3,"ownerId":null}]

curl -X PATCH localhost:3000/cats/1 -H 'content-type: application/json' -d '{"age":4}'
# {"id":1,"name":"Tom","age":4,"ownerId":null}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"ownerId":1}'
# {"id":1,"name":"Tom","age":4,"ownerId":1}

curl localhost:3000/owners/1
# {"id":1,"name":"Ada","catCount":1}

# An unknown cat: the owner's count was bumped first, and rolled back
curl -X POST localhost:3000/cats/42/adopt -H 'content-type: application/json' -d '{"ownerId":1}'
# {"statusCode":404,"message":"Cat 42 not found"}
curl localhost:3000/owners/1
# {"id":1,"name":"Ada","catCount":1}

curl -i -X DELETE localhost:3000/cats/1
# HTTP/1.1 204 No Content
```

## Test

```sh
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

The tests create a database named `sample_24_drizzle_<pid>` (`<pid>` is the test process id) on that server and drop it afterwards;
without `TEST_PG_URL` they are skipped.
