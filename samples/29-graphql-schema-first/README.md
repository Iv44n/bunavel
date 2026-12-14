# 29 · GraphQL, schema first

The cats-and-owners API of sample 28, with the schema written in SDL. Each module keeps its own
`.graphql` file ([cats.graphql](./src/cats/cats.graphql), [owners.graphql](./src/owners/owners.graphql),
which extends `Query`), `typePaths` combines them, and resolver classes bind to types and fields by name.
It shows argument validation with `@Args({ schema })`, a loader-backed field resolver, a subscription, and
the `resolvers` option picking the concrete type of a `Node` interface.

## Run it

```sh
bun src/main.ts        # http://localhost:3000/graphql (GraphiQL in a browser)
bun test
```

## Try it

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"{ cats { name humanAge owner { name } } }"}'
```

```json
{
  "data": {
    "cats": [
      { "name": "Tom", "humanAge": 21, "owner": { "name": "Ada" } },
      { "name": "Felix", "humanAge": 35, "owner": { "name": "Grace" } },
      { "name": "Mittens", "humanAge": 7, "owner": { "name": "Ada" } }
    ]
  }
}
```

`search` returns the `Node` interface; `__resolveType` in `app.module.ts` names each result's type:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"{ search(term: \"a\") { __typename id ... on Owner { name } } }"}'
```

```json
{
  "data": {
    "search": [
      { "__typename": "Owner", "id": "1", "name": "Ada" },
      { "__typename": "Owner", "id": "2", "name": "Grace" }
    ]
  }
}
```

A mutation, then one whose arguments fail the zod schema:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { createCat(input: { name: \"  Luna \", age: 2, ownerId: \"2\" }) { id name } }"}'
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { createCat(input: { name: \"X\", age: 1, ownerId: \"1\" }) { id } }"}'
```

```json
{"data":{"createCat":{"id":"4","name":"Luna"}}}
{"errors":[{"message":"Validation failed","locations":[{"line":1,"column":12}],"path":["createCat"],"extensions":{"issues":[{"in":"args","path":"input.name","message":"Too small: expected string to have >=2 characters"}],"code":"BAD_USER_INPUT","status":400}}],"data":null}
```

Subscriptions work as in sample 28, over Server-Sent Events (`accept: text/event-stream`) or WebSocket.

## Docs

- [Schema first](/docs/graphql/schema-first)
- [Mutations: validating input](/docs/graphql/mutations#validating-input)
- [Loaders](/docs/graphql/loaders)
- [Subscriptions](/docs/graphql/subscriptions)
