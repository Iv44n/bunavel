# 21-typeorm

A cats and owners CRUD API on Postgres with `bunavel/typeorm`. Entities use the entity decorators
from `bunavel/typeorm`, services get their repositories with `@InjectRepository()`, and
`CatsService.adopt()` is `@Transactional()`: the owner's update in `OwnersService` joins the same
transaction, so a failed adoption rolls both back.

Docs: [TypeORM](/docs/data/typeorm) (`docs/content/docs/data/typeorm.mdx`).

## Run

```sh
DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun src/main.ts
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel`, and `PORT` to 3000.
The tables are created from the entities at boot (`synchronize: true`); use migrations in
production.

## Try it

```sh
curl -X POST localhost:3000/owners -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"id":1,"name":"Ada","catCount":0}

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
# {"id":1,"name":"Tom","age":3,"owner":null}

curl localhost:3000/cats
# [{"id":1,"name":"Tom","age":3,"owner":null}]

curl -X PATCH localhost:3000/cats/1 -H 'content-type: application/json' -d '{"age":4}'
# {"id":1,"name":"Tom","age":4,"owner":null}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"ownerId":1}'
# {"id":1,"name":"Tom","age":4,"owner":{"id":1,"name":"Ada","catCount":1}}

# An unknown cat: the owner's count was bumped first, and rolled back
curl -X POST localhost:3000/cats/42/adopt -H 'content-type: application/json' -d '{"ownerId":1}'
# {"statusCode":404,"message":"Cat 42 not found"}
curl localhost:3000/owners/1
# {"id":1,"name":"Ada","catCount":1}

curl -i -X DELETE localhost:3000/cats/1
# HTTP/1.1 204 No Content

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":""}'
# {"statusCode":400,"message":"Validation failed","issues":[{"in":"body","path":"name","message":"Too small: expected string to have >=1 characters"},{"in":"body","path":"age","message":"Invalid input: expected number, received undefined"}]}
```

## Test

```sh
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

The e2e tests create a database named `sample_21_typeorm_<pid>` (`<pid>` is the test process id) on that server and drop it afterwards;
without `TEST_PG_URL` they are skipped. The `OwnersService` unit test needs no database: it provides
the repository token with a fake.
