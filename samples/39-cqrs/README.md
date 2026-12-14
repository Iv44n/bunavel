# 39-cqrs

A cat adoption API built with `bunavel/cqrs`. The controller only sends commands (`CreateCat`,
`AdoptCat`, `RenameCat`) through the `CommandBus` and queries (`GetCat`, `ListCats`,
`GetCatHistory`) through the `QueryBus`. `Cat` is an aggregate: `adopt()` and `rename()` apply
events, and the handler publishes them with `commit()` once the cat is saved. An event handler
keeps each cat's history, and a saga in a separate `welcome` feature turns every `CatAdopted` into
a `SendWelcomePack` command. Errors from that background work go to the `UnhandledExceptionBus`.

Docs: [CQRS](/docs/recipes/cqrs) (`docs/content/docs/recipes/cqrs.mdx`) and
[Aggregates and sagas](/docs/recipes/cqrs-aggregates-and-sagas).

## Run

```sh
bun src/main.ts
```

`PORT` defaults to 3000. Everything is kept in memory.

## Try it

```sh
curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom"}'
# {"id":1,"name":"Tom"}
curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Kit"}'
# {"id":2,"name":"Kit"}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"owner":"Ann"}'
# {"id":1,"name":"Tom","owner":"Ann"}

curl -X PATCH localhost:3000/cats/1 -H 'content-type: application/json' -d '{"name":"Thomas"}'
# {"id":1,"name":"Thomas","owner":"Ann"}

curl 'localhost:3000/cats?available=true'
# [{"id":2,"name":"Kit"}]

curl localhost:3000/cats/1/history
# [{"type":"CatAdopted","catId":1,"owner":"Ann"},{"type":"CatRenamed","catId":1,"name":"Thomas"}]

# Sent by the saga after the adoption; the cats feature doesn't know about it.
curl localhost:3000/welcome-packs
# [{"catId":1,"owner":"Ann","sentAt":"2026-12-14T13:52:46.482Z"}]

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"owner":"Bo"}'
# {"statusCode":409,"message":"Thomas already has a home"}

curl localhost:3000/cats/9
# {"statusCode":404,"message":"Cat 9 not found"}
```

## Test

```sh
bun test
```

- `cats.e2e.test.ts` drives the API, waiting for event handlers and saga commands with
  `eventBus.idle()`.
- `cat.model.test.ts` tests the aggregate alone: recorded events, a refused adoption, and
  rebuilding a cat with `loadFromHistory()`.
- `welcome.saga.test.ts` overrides `SendWelcomePackHandler` with a fake, which still receives the
  saga's commands, and shows a failing one reported to the `UnhandledExceptionBus`.

No service is needed.
