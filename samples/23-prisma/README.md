# 23-prisma

A cats and owners CRUD API on Postgres with `bunavel/prisma`. The sample has its own
`prisma/schema.prisma`, and its generated Prisma 7 client runs on `SqlModule`'s `Bun.sql` pool
through the `PrismaBunSql` adapter (`sql: 'default'`). Repositories query through the transaction
host's `host.tx`, and `CatsService.adopt()` is `@Transactional()`, so both repositories' writes
share one interactive transaction and a failed adoption rolls both back.

Docs: [Prisma](/docs/data/prisma) (`docs/content/docs/data/prisma.mdx`) and [SQL](/docs/data/sql).

## Generate the client

The client is generated into `src/generated/prisma`, which is gitignored, so generate it before
running, testing or typechecking the sample:

```sh
cd samples/23-prisma
bunx prisma generate
```

Run it again after every change to `prisma/schema.prisma`.

## Run

```sh
export DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel
bunx prisma db push   # creates the tables; use `prisma migrate` in a real app
bun src/main.ts
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel` (in the app and in
`prisma.config.ts`, which the Prisma CLI reads), and `PORT` to 3000.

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
bunx prisma generate
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

The tests create a database named `sample_23_prisma_<pid>` (`<pid>` is the test process id) on that server, create its tables with
`prisma db push`, and drop it afterwards; without `TEST_PG_URL` they are skipped.
