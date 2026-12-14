# 32 · Sessions

Server-side sessions with `bunavel/session`: the browser holds only a signed `sid` cookie. An anonymous
visitor fills a cart, logs in (`login()` gives the session a new id and keeps the cart), sees a flash
message once, reaches a route protected by `AuthGuard` through `sessionAuthenticator()`, and logs out
(`logout()` destroys the session and clears the cookie). Session data is checked by a zod schema, and
sessions live in memory, or in Redis when `REDIS_URL` is set.

## Run it

```sh
bun src/main.ts                                    # memory store
REDIS_URL=redis://localhost:6379 bun src/main.ts   # Redis store, keys under sample_32_sessions:
bun test                                           # the Redis suite runs when TEST_REDIS_URL is set
```

`SESSION_SECRET` (at least 32 characters) signs the cookie. It is required in production; elsewhere a
development value is used when it is unset. A session ends after 30 minutes without a request
(`idleTimeout`, which is also the cookie's `Max-Age`) and after 12 hours however active
(`absoluteTimeout`).
The one account is `ada@example.com` / `correct horse battery`.

## Try it

The first change to the session creates it and sends its cookie (`-c` / `-b` keep it in a jar):

```sh
curl -i -c jar.txt -X POST http://localhost:3000/cart/BOOK-1
curl -b jar.txt -c jar.txt -X POST http://localhost:3000/cart/PEN-2
curl -i -b jar.txt http://localhost:3000/account
```

```text
Set-Cookie: sid=QXAfBhEsW2Pkq0XWDB-wZ8dBvpysDMDPJ1VgQ2sk6jc.9D_oXomNItn8_m-lBwb1ih3tfB19jkMYkXzloDro1lk; Path=/; Max-Age=1800; HttpOnly; SameSite=Lax
{"items":["BOOK-1"]}
{"items":["BOOK-1","PEN-2"]}
HTTP/1.1 401 Unauthorized
```

Log in. The flash message shows once, and the cart is still there:

```sh
curl -b jar.txt -c jar.txt -X POST http://localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse battery"}'
curl -b jar.txt http://localhost:3000/account
curl -b jar.txt http://localhost:3000/account
curl -b jar.txt http://localhost:3000/cart
```

```json
{"signedIn":true}
{"user":{"id":"u1","email":"ada@example.com","name":"Ada"},"messages":["Welcome back, Ada"]}
{"user":{"id":"u1","email":"ada@example.com","name":"Ada"},"messages":[]}
{"items":["BOOK-1","PEN-2"]}
```

Log out, and a wrong password:

```sh
curl -i -b jar.txt -c jar.txt -X POST http://localhost:3000/auth/logout
curl -X POST http://localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"nope"}'
```

```text
Set-Cookie: sid=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=Lax
{"signedIn":false}
{"statusCode":401,"message":"Wrong email or password"}
```

## Docs

- [Session](/docs/http/session)
- [Authentication](/docs/security/authentication)
