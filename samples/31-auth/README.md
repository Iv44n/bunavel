# 31 · Authentication and authorization with Better Auth

Email and password accounts with [Better Auth](https://www.better-auth.com) on `bun:sqlite`, wired in with
`BetterAuthModule`. Sign-up, sign-in and sign-out are Better Auth's own endpoints under `/api/auth`, and
its session cookie resolves `ctx.user` on every request. A global `AuthGuard` protects every route except
those marked `@Public()`, a `cat` policy lets only a cat's owner (or an admin) change it, and
`@Roles('admin')` guards a destructive route, with roles from Better Auth's admin plugin (`user.role`).
Every new user gets the `user` role; an operator grants `admin` out of band with `bun run make-admin`.
Passwords are hashed with `Bun.password` (argon2id) through `bunPassword()`, and `useCsrf()` refuses
cross-site writes, since the session is a cookie (sample 34 adds CSRF tokens). `ctx.user`, role names
and policy abilities are typed through `Register` in [src/types.d.ts](./src/types.d.ts).

## Run it

```sh
bun src/main.ts                          # http://localhost:3000, users in ./auth.sqlite
bun run make-admin admin@example.com     # after that user signed up
bun test                                 # an in-memory database
```

| Variable             | Default                                                |
| -------------------- | ------------------------------------------------------ |
| `AUTH_DATABASE`      | `auth.sqlite`                                          |
| `BETTER_AUTH_URL`    | `http://localhost:3000` (required in production)       |
| `BETTER_AUTH_SECRET` | a development value outside production; required in it |

## Try it

Without a session, a protected route answers 401:

```sh
curl -i http://localhost:3000/me
```

```text
HTTP/1.1 401 Unauthorized
```

Sign up (the cookie jar keeps the session cookie), then call protected routes:

```sh
curl -c ada.txt -X POST http://localhost:3000/api/auth/sign-up/email -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse battery","name":"Ada"}'
curl -b ada.txt http://localhost:3000/me
curl -b ada.txt -X POST http://localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom"}'
curl http://localhost:3000/cats
```

```text
{"token":"sq5dp684PjyF0BBZEJEmcFqtIkgc9YRx","user":{"name":"Ada","email":"ada@example.com","emailVerified":false,"image":null,"createdAt":"2026-12-14T14:07:58.566Z","updatedAt":"2026-12-14T14:07:58.566Z","role":"user","banned":false,"banReason":null,"banExpires":null,"id":"CBbUEYwGEshqAxHB8T9DHQOnxGxzQBX5"}}
{"id":"CBbUEYwGEshqAxHB8T9DHQOnxGxzQBX5","email":"ada@example.com","name":"Ada","role":"user","expiresAt":"2026-12-21T14:07:58.569Z"}
{"id":1,"name":"Tom","ownerId":"CBbUEYwGEshqAxHB8T9DHQOnxGxzQBX5"}
[{"id":1,"name":"Tom","ownerId":"CBbUEYwGEshqAxHB8T9DHQOnxGxzQBX5","mine":false}]
```

Another user can't rename Ada's cat (the policy), nor use the admin-only route (the role), and nobody
can pick their own role at sign-up:

```sh
curl -c bob.txt -X POST http://localhost:3000/api/auth/sign-up/email -H 'content-type: application/json' \
  -d '{"email":"bob@example.com","password":"correct horse battery","name":"Bob"}'
curl -b bob.txt -X PATCH http://localhost:3000/cats/1 -H 'content-type: application/json' -d '{"name":"Mine now"}'
curl -b bob.txt -X DELETE http://localhost:3000/cats
curl -X POST http://localhost:3000/api/auth/sign-up/email -H 'content-type: application/json' \
  -d '{"email":"mallory@example.com","password":"correct horse battery","name":"Mallory","role":"admin"}'
```

```text
{"statusCode":403,"message":"Not allowed to cat.update"}
{"statusCode":403,"message":"Missing role"}
{"message":"role is not allowed to be set","code":"FIELD_NOT_ALLOWED"}
```

An admin, made by the operator, passes both, through the policy's `before()` and `@Roles('admin')`:

```sh
curl -c admin.txt -X POST http://localhost:3000/api/auth/sign-up/email -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"correct horse battery","name":"Admin"}'
bun run make-admin admin@example.com
curl -b admin.txt -X PATCH http://localhost:3000/cats/1 -H 'content-type: application/json' -d '{"name":"Tom II"}'
curl -i -b admin.txt -X DELETE http://localhost:3000/cats
```

```text
admin@example.com is now an admin
{"id":1,"name":"Tom II","ownerId":"CBbUEYwGEshqAxHB8T9DHQOnxGxzQBX5"}
HTTP/1.1 204 No Content
```

A wrong password at sign-in:

```sh
curl -X POST http://localhost:3000/api/auth/sign-in/email -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"nope nope nope"}'
```

```json
{ "message": "Invalid email or password", "code": "INVALID_EMAIL_OR_PASSWORD" }
```

## Docs

- [Authentication](/docs/security/authentication)
- [Authorization](/docs/security/authorization)
- [CSRF protection](/docs/security/csrf)
- [Encryption and hashing: with Better Auth](/docs/security/encryption-and-hashing#with-better-auth)
