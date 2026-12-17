# Google login

The notes API from [`rest-api-jwt`](../rest-api-jwt), plus Google sign-in. A client signs the user
in with Google Identity Services, gets an ID token, and posts it to `POST /auth/google`; the API
verifies it (an RS256 signature by one of Google's keys, issuer, audience, times, nonce, a verified
email) and answers with its own access and refresh tokens. Better Auth creates the user on the
first Google sign-in and keeps the Google account as a connected account.

Signed-in users list, connect and disconnect their sign-in methods at `/me/accounts`. Changes need
a sign-in from the last five minutes and sign out the user's other sessions. A Google sign-in never
joins an existing account by email (implicit linking is off): the owner connects Google instead.

`better-auth` is pinned to `~1.7.30`: `AccountsService` reads and writes Better Auth's `account`
table with SQL (each change in a transaction that locks the user), so it depends on its columns.

The step-by-step tutorial is at [/docs/tutorials/google-login](/docs/tutorials/google-login).

## Run it

```sh
cp .env.example .env     # DATABASE_URL, BETTER_AUTH_SECRET and GOOGLE_CLIENT_ID
bun run db:migrate
bun run start:dev        # http://localhost:3000, API reference at /docs
```

Besides the variables of `rest-api-jwt`:

| Variable               | Default                                          |
| ---------------------- | ------------------------------------------------ |
| `GOOGLE_CLIENT_ID`     | required: your OAuth client id                   |
| `GOOGLE_CLIENT_SECRET` | empty (only the redirect flow needs it)          |
| `GOOGLE_JWKS_URL`      | `https://www.googleapis.com/oauth2/v3/certs`     |
| `RECENT_AUTH_MAX_AGE`  | `300` seconds: how recent a sign-in changes need |

## Test it

```sh
TEST_PG_URL=postgres://postgres@localhost:5432/postgres bun test
```

The tests never call Google. `test/support/fake-google.ts` generates an RSA key pair, serves its
public half as a JWKS with `Bun.serve`, and signs ID tokens with the private half; the app's
`GOOGLE_JWKS_URL` points at it. The verifier's unit tests always run; the e2e tests need
`TEST_PG_URL` and create (then drop) a database of their own.

## Try it

`$ID_TOKEN` is the `credential` Google Identity Services hands your page. These outputs come from a
run against the fake Google:

```sh
curl -X POST localhost:3000/auth/google -H 'content-type: application/json' \
  -d "{\"idToken\":\"$ID_TOKEN\"}"
curl localhost:3000/me/accounts -H "authorization: Bearer $TOKEN"
```

```json
{"tokenType":"Bearer","accessToken":"eyJhbGciOiJFZERTQSIsImtpZCI6ImxDMGN6TDA1Q2x6Szk5V29JV0tIZm81UmI4M2ZsUlJaIn0.eyJpYXQiOjE3OTcyNjAzNjksInN1YiI6IkZka0hvTHl0Y0hFSUFXb3Raa2JPbVRmcjhqMWpZNUtDIiwiZW1haWwiOiJhZGFAZ21haWwuY29tIiwibmFtZSI6IkFkYSBMb3ZlbGFjZSIsInNpZCI6IjI0NGYxNjQ5LTE5MTUtNDA4NS05OTFlLTdlNDhhZWYyODI1MiIsImF1dGhfdGltZSI6MTc5NzI2MDM2OSwiZXhwIjoxNzk3MjYxMjY5LCJpc3MiOiJodHRwOi8vbG9jYWxob3N0OjMwMDAiLCJhdWQiOiJodHRwOi8vbG9jYWxob3N0OjMwMDAifQ.YmQVTk2GxbGFqPw3S1pK6kEbNjZbAgMw286Vcjl8p56IfF0FwPO52gKjek1HR4AiTwTLF3xSV-2FT4y8C_MeDw","expiresIn":900,"refreshToken":"Hg42cKKKJAOQ2kpu8KCaAhq1pPuA2AzIUZHGl0Vex_I"}
[{"provider":"google","accountId":"109876543210987654321","connectedAt":"2026-12-14T14:59:29.867Z"}]
```

A Google sign-in with the email of an existing account is refused:

```json
{
  "statusCode": 409,
  "message": "This email already has an account: sign in to it, then connect Google"
}
```

The owner connects Google after a fresh sign-in instead (their other sessions are signed out):

```sh
curl -X POST localhost:3000/me/accounts/google -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"idToken\":\"$ID_TOKEN\"}"
```

```json
[
  {
    "provider": "credential",
    "accountId": "RzOoGu087UU8SnLWH06YGBRFm4wepx75",
    "connectedAt": "2026-12-14T14:59:30.037Z"
  },
  {
    "provider": "google",
    "accountId": "101111111111111111111",
    "connectedAt": "2026-12-14T14:59:30.201Z"
  }
]
```

With an access token from a sign-in more than five minutes old:

```json
{ "statusCode": 403, "message": "Sign in again to change how you sign in" }
```

The `Dockerfile` copies `bun.lock`, which a project created with `bunavel new` has. This copy lives
in the bunavel repository, whose one lockfile is at the root: in a standalone copy, run `bun install`
once to create it.

## Docs

- [Authentication](/docs/security/authentication)
- [Rate limiting](/docs/security/rate-limiting)
- [Error mapping](/docs/http/error-mapping)
- [Testing](/docs/fundamentals/testing)
- [Deployment](/docs/deployment)
