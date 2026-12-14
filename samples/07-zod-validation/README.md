# 07 · Zod validation

Route input validated and transformed with zod: a body with trimming, defaults, a date transform and a
cross-field refinement; a discriminated union; coerced and bounded query values; numeric params; and a
header schema. `Ctx<path, { body: typeof Schema }>` types each handler from its schemas, and a global
exception filter replaces the default `400` with the app's own `422` error shape.

## Run it

```sh
bun src/main.ts     # PORT defaults to 3000
bun test            # e2e tests, plus compile-time Ctx checks that `bunx tsc --noEmit` verifies
```

## Try it

```sh
$ curl -X POST localhost:3000/users -H 'idempotency-key: 0193b6f2-6c1e-7cc0-8a5e-3f1c2d4e5f60' \
    -H 'content-type: application/json' \
    -d '{"email":"  Ada@Example.COM ","name":"Ada","password":"correct horse","confirmPassword":"correct horse","birthday":"1815-12-10"}'
{"id":1,"email":"ada@example.com","name":"Ada","birthday":"1815-12-10","role":"member","tags":[]}

$ curl -X POST localhost:3000/users -H 'idempotency-key: 0193b6f2-6c1e-7cc0-8a5e-3f1c2d4e5f60' \
    -H 'content-type: application/json' \
    -d '{"email":"nope","name":"A","password":"short","confirmPassword":"x","birthday":"soon"}'
{"type":"validation_error","title":"Your request has invalid fields","errors":[{"location":"body","field":"email","message":"Enter a valid email address"},{"location":"body","field":"name","message":"Name must be at least 2 characters"},{"location":"body","field":"password","message":"Password must be at least 8 characters"},{"location":"body","field":"birthday","message":"Invalid ISO date"},{"location":"body","field":"confirmPassword","message":"Passwords do not match"}]}

$ curl -X POST localhost:3000/users -H 'content-type: application/json' -d '{}'
{"type":"validation_error","title":"Your request has invalid fields","errors":[{"location":"headers","field":"idempotency-key","message":"idempotency-key must be a UUID"}]}

$ curl 'localhost:3000/users?perPage=500'
{"type":"validation_error","title":"Your request has invalid fields","errors":[{"location":"query","field":"perPage","message":"Too big: expected number to be <=50"}]}

$ curl 'localhost:3000/users?role=member'
{"page":1,"perPage":10,"data":[{"id":1,"email":"ada@example.com","name":"Ada","birthday":"1815-12-10","role":"member","tags":[]}]}

$ curl -X POST localhost:3000/payments -H 'content-type: application/json' \
    -d '{"amount":12.5,"currency":"EUR","source":{"method":"bank_transfer","iban":"DE89370400440532013000"}}'
{"status":"accepted","summary":"12.50 EUR via IBAN DE89370400440532013000"}
```

Parts are validated in order (params, query, headers, files, body) and the first part that fails ends
the request, which is why the request with the empty body `{}` (and no `idempotency-key`) reports only
the missing header.

## What to look at

- `src/users/dto/create-user.dto.ts`: one export is both the schema (for the decorator) and its output
  type (for the service); the output has a `Date` and no `confirmPassword`.
- `src/payments/payments.controller.ts`: `ctx.body.source` narrows on `method`.
- `src/common/filters/validation.filter.ts`: `@Catch(ValidationException)` reshapes `error.issues`;
  registered with `app.useGlobalFilters()` in `src/app.setup.ts`.
- `test/ctx-types.test.ts`: `@ts-expect-error` lines prove a `Ctx` that doesn't match its route's
  schema or path is a compile error.

## Docs

- [Validation](/docs/overview/validation)
- [Controllers](/docs/overview/controllers#the-request-context), [Exception filters](/docs/overview/exception-filters)
