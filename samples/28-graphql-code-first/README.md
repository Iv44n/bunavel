# 28 · GraphQL, code first

A cats-and-owners GraphQL API whose schema is generated from decorated classes. It shows object types
with a getter field, queries with arguments, mutations with an input type validated by a zod schema, an
`owner` field resolver batched through a loader, and a `catAdded` subscription filtered by owner. The
generated SDL is written to [`schema.gql`](./schema.gql) at boot.

## Run it

```sh
bun src/main.ts        # http://localhost:3000/graphql (GraphiQL in a browser)
bun test
```

## Try it

Cats with their owners. Three cats, two owners, and the `owner` loader runs once:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"{ cats { id name humanAge owner { name } } }"}'
```

```json
{
  "data": {
    "cats": [
      { "id": "1", "name": "Tom", "humanAge": 21, "owner": { "name": "Ada" } },
      { "id": "2", "name": "Felix", "humanAge": 35, "owner": { "name": "Grace" } },
      { "id": "3", "name": "Mittens", "humanAge": 7, "owner": { "name": "Ada" } }
    ]
  }
}
```

A mutation; the zod schema trims the name:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { createCat(input: { name: \"  Luna \", age: 2, ownerId: \"2\" }) { id name owner { name } } }"}'
```

```json
{ "data": { "createCat": { "id": "4", "name": "Luna", "owner": { "name": "Grace" } } } }
```

Input that fails the schema, and an `HttpException` thrown by a resolver:

```sh
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { createCat(input: { name: \"X\", age: 1, ownerId: \"1\" }) { id } }"}'
curl -s -X POST http://localhost:3000/graphql -H 'content-type: application/json' \
  -d '{"query":"mutation { removeCat(id: \"99\") }"}'
```

```json
{"errors":[{"message":"Validation failed","locations":[{"line":1,"column":12}],"path":["createCat"],"extensions":{"issues":[{"in":"args","path":"input.name","message":"Too small: expected string to have >=2 characters"}],"code":"BAD_USER_INPUT","status":400}}],"data":null}
{"errors":[{"message":"Cat 99 not found","locations":[{"line":1,"column":12}],"path":["removeCat"],"extensions":{"code":"NOT_FOUND","status":404}}],"data":null}
```

Subscribe over Server-Sent Events, then create a cat for owner 1 from another terminal:

```sh
curl -N http://localhost:3000/graphql -H 'content-type: application/json' \
  -H 'accept: text/event-stream' \
  -d '{"query":"subscription { catAdded(ownerId: \"1\") { name } }"}'
```

```text
:

event: next
data: {"data":{"catAdded":{"name":"Smokey"}}}
```

The same subscription works over WebSocket (`ws://localhost:3000/graphql`, `graphql-transport-ws`), for
example from GraphiQL.

## Docs

- [Quick start](/docs/graphql/quick-start)
- [Resolvers](/docs/graphql/resolvers)
- [Mutations](/docs/graphql/mutations)
- [Loaders](/docs/graphql/loaders)
- [Subscriptions](/docs/graphql/subscriptions)
