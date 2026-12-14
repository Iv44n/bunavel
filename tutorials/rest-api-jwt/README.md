# REST API with JWT authentication

A notes API on PostgreSQL. Users sign up with an email and a password and get two tokens: a
short-lived JWT access token, sent as `Authorization: Bearer <token>` on every request, and a
refresh token that trades, once, for a new pair at `/auth/refresh`. Presenting a used refresh
token again signs that user out everywhere.

- [Better Auth](https://www.better-auth.com) keeps users and password hashes (argon2id, through
  `Bun.password`), and its `jwt` plugin signs the access tokens with a rotating Ed25519 key.
- Refresh tokens are the app's own: stored as SHA-256 hashes, rotated atomically, with an idle
  expiry (7 days) and an absolute one per sign-in (30 days).
- `bunavel/auth` turns a verified access token into `ctx.user`; a global `AuthGuard` protects every
  route not marked `@Public()`, and `bunavel/throttler` rate-limits the `/auth` routes per client IP.
- OpenAPI document at `/openapi.json` (reference at `/docs`), liveness and readiness checks.

The step-by-step tutorial that builds this app is at
[/docs/tutorials/rest-api-jwt](/docs/tutorials/rest-api-jwt).

## Run it

```sh
cp .env.example .env     # then set DATABASE_URL and BETTER_AUTH_SECRET (openssl rand -base64 32)
bun run db:migrate       # Better Auth's tables, refresh tokens and notes
bun run start:dev        # http://localhost:3000, API reference at /docs
```

| Variable             | Default                                                      |
| -------------------- | ------------------------------------------------------------ |
| `PORT`               | `3000`                                                       |
| `DATABASE_URL`       | `postgres://bunavel:bunavel@localhost:5432/bunavel`          |
| `BETTER_AUTH_SECRET` | required, at least 32 characters                             |
| `BETTER_AUTH_URL`    | `http://localhost:3000`; required when `NODE_ENV=production` |
| `ACCESS_TOKEN_TTL`   | `900` seconds                                                |
| `REFRESH_TOKEN_TTL`  | `604800` seconds (a refresh token unused for 7 days expires) |
| `SESSION_MAX_AGE`    | `2592000` seconds (a sign-in lasts 30 days at most)          |
| `AUTH_RATE_LIMIT`    | `10` requests a minute per client IP and `/auth` route       |
| `TOKEN_RATE_LIMIT`   | `60` a minute per client IP on refresh and sign-out          |
| `TRUST_PROXY`        | `0`: the number of proxies in front of the app               |

Behind a proxy, set `TRUST_PROXY` (only if clients can't reach the app directly), or every client
shares the proxy's limit. An hourly job (`bunavel/schedule`) deletes expired refresh tokens. `/docs` and `/openapi.json` are public.

## Test it

```sh
TEST_PG_URL=postgres://postgres@localhost:5432/postgres bun test
```

The e2e tests create a database of their own on that server (`tutorial_rest_api_jwt_<random>`)
and drop it afterwards. Without `TEST_PG_URL` they are skipped and only the unit tests run.

## Try it

```sh
curl -X POST localhost:3000/auth/sign-up -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse battery","name":"Ada"}'
```

```json
{
  "tokenType": "Bearer",
  "accessToken": "eyJhbGciOiJFZERTQSIsImtpZCI6InZySTRBbWVscDVOeDN1RHBVTFV5OGE1NjhMN2xZRXY0In0.eyJpYXQiOjE3OTcyNjAzMjksInN1YiI6IkJHZHAzR0d6a3p2aHZSb1NQYndzVjBXZHNKSGlYWnN1IiwiZW1haWwiOiJhZGFAZXhhbXBsZS5jb20iLCJuYW1lIjoiQWRhIiwic2lkIjoiZWNlOGQ2ZGItY2RmYy00Y2RkLWExNTYtNWM4ZTA1MDkzZjE0IiwiYXV0aF90aW1lIjoxNzk3MjYwMzI5LCJleHAiOjE3OTcyNjEyMjksImlzcyI6Imh0dHA6Ly9sb2NhbGhvc3Q6MzAwMCIsImF1ZCI6Imh0dHA6Ly9sb2NhbGhvc3Q6MzAwMCJ9.3TqWctE3Xra0jtCPRpEMl7o4_a6wH_eqGCab2XaKN90STgRJK5uxVtkiFKeSVI10GEcOQufGuJ75jbSvwR8RCw",
  "expiresIn": 900,
  "refreshToken": "FRnU2shj1acLz8Em4A4jOI3hztwl-d7R4KCMRacuy0k"
}
```

```sh
TOKEN=eyJhbGciOiJFZERTQSIs...   # the accessToken above
curl -X POST localhost:3000/notes -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"title":"Groceries","body":"Milk, eggs"}'
curl "localhost:3000/notes?q=milk" -H "authorization: Bearer $TOKEN"
```

```json
{"id":"75d19a2e-7399-4028-bda7-5d2f1536f1fe","title":"Groceries","body":"Milk, eggs","createdAt":"2026-12-14T14:58:49.626Z","updatedAt":"2026-12-14T14:58:49.626Z"}
{"items":[{"id":"75d19a2e-7399-4028-bda7-5d2f1536f1fe","title":"Groceries","body":"Milk, eggs","createdAt":"2026-12-14T14:58:49.626Z","updatedAt":"2026-12-14T14:58:49.626Z"}],"total":1,"limit":20,"offset":0}
```

Refresh once, then try the used refresh token again: it is refused, and so is the new one, because
the reuse signed the user out everywhere:

```sh
curl -X POST localhost:3000/auth/refresh -H 'content-type: application/json' \
  -d '{"refreshToken":"FRnU2shj1acLz8Em4A4jOI3hztwl-d7R4KCMRacuy0k"}'
```

```json
{ "statusCode": 401, "message": "Invalid or expired refresh token" }
```

The eleventh sign-in attempt within a minute:

```text
HTTP/1.1 429 Too Many Requests
retry-after: 59
```

## Deploy

`bun run build` bundles the app into `dist/main.js`; `bun dist/main.js migrate` updates the schema
and `bun dist/main.js` serves. The `Dockerfile` builds that bundle on `oven/bun`. Probes:
`GET /health/live` and `GET /health/ready`.

The `Dockerfile` copies `bun.lock`, which a project created with `bunavel new` has. This copy lives
in the bunavel repository, whose one lockfile is at the root: in a standalone copy, run `bun install`
once to create it.

## Docs

- [Authentication](/docs/security/authentication)
- [Rate limiting](/docs/security/rate-limiting)
- [Configuration](/docs/application/configuration)
- [SQL](/docs/data/sql)
- [OpenAPI](/docs/openapi/introduction) and [its security page](/docs/openapi/security)
- [Health checks](/docs/reliability/health-checks)
- [Deployment](/docs/deployment)
