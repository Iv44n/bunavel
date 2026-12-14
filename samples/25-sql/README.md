# 25-sql

A cats and owners CRUD API on Postgres with `bunavel/sql`, which injects Bun's own SQL client
(`Bun.sql`). Repositories inject `Sql` and write tagged-template queries, whose values are sent as
parameters. `CatsService.adopt()` runs `sql.begin()` and hands its `tx` to both repositories, so the
owner's update and the cat's commit or roll back together.

Docs: [SQL](/docs/data/sql) (`docs/content/docs/data/sql.mdx`), and Bun's
[SQL documentation](https://bun.com/docs/runtime/sql).

## Run

```sh
DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun src/main.ts
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel`, and `PORT` to 3000.
`SchemaService` runs `src/database/schema.sql` at boot (`create table if not exists`); a real app
would run migrations.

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

The e2e tests create a database named `sample_25_sql_<pid>` (`<pid>` is the test process id) on that server and drop it afterwards;
without `TEST_PG_URL` they are skipped. The `OwnersService` unit test needs no database: it provides
the repository as an in-memory fake.
