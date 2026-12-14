# 22-mongoose

A cats and owners CRUD API on MongoDB with `bunavel/mongoose`. Schemas are classes built with
`@Schema()`, `@Prop()` and `SchemaFactory`, services get their models with `@InjectModel()`, and
`CatsService.adopt()` is `@Transactional()`: every query of the connection's models inside it joins
the transaction without passing a `{ session }`, so a failed adoption rolls both writes back.

Docs: [MongoDB](/docs/data/mongodb) (`docs/content/docs/data/mongodb.mdx`).

## Run

Transactions need a replica set; a single-node one is enough in development.

```sh
MONGO_URL='mongodb://localhost:27017/bunavel?replicaSet=rs0' bun src/main.ts
```

`MONGO_URL` defaults to `mongodb://localhost:27017/bunavel?replicaSet=rs0`, and `PORT` to 3000.

## Try it

The ids are ObjectIds, so yours will differ.

```sh
curl -X POST localhost:3000/owners -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"name":"Ada","catCount":0,"_id":"6b1ff16ae6bf9205d4b3543b"}

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
# {"name":"Tom","age":3,"owner":null,"_id":"6b1ff16ae6bf9205d4b3543c"}

curl localhost:3000/cats
# [{"_id":"6b1ff16ae6bf9205d4b3543c","name":"Tom","age":3,"owner":null}]

curl -X PATCH localhost:3000/cats/6b1ff16ae6bf9205d4b3543c -H 'content-type: application/json' -d '{"age":4}'
# {"_id":"6b1ff16ae6bf9205d4b3543c","name":"Tom","age":4,"owner":null}

curl -X POST localhost:3000/cats/6b1ff16ae6bf9205d4b3543c/adopt -H 'content-type: application/json' \
  -d '{"ownerId":"6b1ff16ae6bf9205d4b3543b"}'
# {"_id":"6b1ff16ae6bf9205d4b3543c","name":"Tom","age":4,"owner":"6b1ff16ae6bf9205d4b3543b"}

curl localhost:3000/owners/6b1ff16ae6bf9205d4b3543b
# {"_id":"6b1ff16ae6bf9205d4b3543b","name":"Ada","catCount":1}

# An unknown cat: the owner's count was bumped first, and rolled back
curl -X POST localhost:3000/cats/000000000000000000000000/adopt -H 'content-type: application/json' \
  -d '{"ownerId":"6b1ff16ae6bf9205d4b3543b"}'
# {"statusCode":404,"message":"Cat 000000000000000000000000 not found"}
curl localhost:3000/owners/6b1ff16ae6bf9205d4b3543b
# {"_id":"6b1ff16ae6bf9205d4b3543b","name":"Ada","catCount":1}

curl localhost:3000/cats/nope
# {"statusCode":400,"message":"Validation failed","issues":[{"in":"params","path":"id","message":"Expected an ObjectId"}]}

curl -i -X DELETE localhost:3000/cats/6b1ff16ae6bf9205d4b3543c
# HTTP/1.1 204 No Content
```

## Test

```sh
TEST_MONGO_URL='mongodb://localhost:27017/?replicaSet=rs0' bun test
```

The tests use a database named `sample_22_mongoose_<pid>` (`<pid>` is the test process id) on that server and drop it afterwards; without
`TEST_MONGO_URL` they are skipped.
