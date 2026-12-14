# graphql-api

A blog API on `bunavel/graphql` and PostgreSQL: rate-limited sign-up and sign-in mutations with bearer
tokens checked on every operation (so a sign-out takes effect on open WebSockets too), complexity limits,
drafts visible only to their author, a published feed with cursor pagination, comments loaded in
batches, and a `commentAdded` subscription over WebSocket or Server-Sent Events. The tutorial that
builds it step by step is [GraphQL API](/docs/tutorials/graphql-api)
(`docs/content/docs/tutorials/graphql-api.mdx`).

## Run

```sh
cp .env.example .env          # DATABASE_URL defaults to postgres://bunavel:bunavel@localhost:5432/graphql_api
bun run start:dev             # http://localhost:3000/graphql (GraphiQL in a browser)
```

The tables are created at boot. In production (`NODE_ENV=production`) `DATABASE_URL` is required.

## Try it

```sh
curl -s localhost:3000/graphql -H 'content-type: application/json' -d '{"query":
  "mutation { signUp(input: { email: \"ada@example.com\", name: \"Ada\", password: \"correct horse battery\" }) { token user { id name } } }"}'
# {"data":{"signUp":{"token":"_ahvTgoKOh_QPfySxG3mxzditQdsNSS_X38mtIZZ2zU","user":{"id":"1","name":"Ada"}}}}

curl -s localhost:3000/graphql -H 'content-type: application/json' -H "authorization: Bearer $TOKEN" \
  -d '{"query":"mutation { createPost(input: { title: \"Hello\", body: \"My first post\" }) { id publishedAt } }"}'
# {"data":{"createPost":{"id":"1","publishedAt":null}}}

curl -s localhost:3000/graphql -H 'content-type: application/json' -d '{"query":"{ post(id: \"1\") { title } }"}'
# {"data":{"post":null}}       (a draft, and no token)

curl -s localhost:3000/graphql -H 'content-type: application/json' -H "authorization: Bearer $TOKEN" \
  -d '{"query":"mutation { publishPost(id: \"1\") { id publishedAt } }"}'
# {"data":{"publishPost":{"id":"1","publishedAt":"2026-12-14T15:14:14.897Z"}}}

curl -N localhost:3000/graphql -H 'content-type: application/json' -H 'accept: text/event-stream' \
  -d '{"query":"subscription { commentAdded(postId: \"1\") { body author { name } } }"}'
# event: next
# data: {"data":{"commentAdded":{"body":"First!","author":{"name":"Ada"}}}}
```

`schema.gql` is the generated schema, rewritten in development when it changes.

## Test

```sh
TEST_PG_URL=postgres://postgres@localhost:5432/postgres bun test
```

The e2e tests create a database named `example_graphql_api_<file>_<pid>` on that server and drop it
afterwards; without `TEST_PG_URL` they are skipped and only the cursor unit tests run.
`AUTH_RATE_LIMIT` (default 10 a minute) limits `signUp` and `signIn` per client IP.
