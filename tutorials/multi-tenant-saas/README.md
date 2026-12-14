# Multi-tenant SaaS backend

The finished app of the [Multi-tenant SaaS backend](/docs/tutorials/multi-tenant-saas) tutorial: a
Postgres API where users sign up, create organizations, invite teammates by email with a role, and
share projects that belong to one organization. Every change is recorded in an audit log, in the
same transaction as the change. The data layer is Drizzle ORM (`bunavel/drizzle`) with drizzle-kit
migrations in `drizzle/`.

- Accounts with opaque bearer tokens (only their SHA-256 is stored) and `Passwords` (argon2id),
  wired into `AuthModule` from `bunavel/auth`.
- `TenantGuard` resolves the organization of every `/orgs/:orgId/...` route from the caller's
  membership: a non-member gets a 404, and every query is scoped by that membership's org id.
- Roles per organization (owner > admin > member) with a `@MinRole()` decorator.
- Invitations: hashed, single-use, expiring tokens, compared in constant time, sent with
  `bunavel/mail`, and one open invitation per email (a partial unique index). You invite to and
  revoke only roles below your own, and an invitation dies if its inviter loses that rank.
- Rate limits from `bunavel/throttler`: a strict one on sign-up, login, inviting and accepting.

## Run it

```sh
cp .env.example .env               # then point DATABASE_URL at your Postgres
bun run migrate                    # applies the migrations in drizzle/
bun run start:dev                  # http://localhost:3000
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

After a change to `src/database/schema.ts`, `bun run db:generate` writes the next migration.

Each test file boots the app on a database of its own (`tutorial_multi_tenant_<pid>_<n>`),
migrated with the files in `drizzle/` and dropped when the file ends, so `bun test` works from this
folder and from the repository root. Most tests run inside a transaction that rolls back, with lock
and statement timeouts so a stuck test can't hang the rest; the concurrency and audit-rollback tests
commit. Without `TEST_PG_URL` the database tests are skipped; the config and `TenantGuard` tests
always run.

The role in `TEST_PG_URL` must be allowed to create databases (`CREATEDB`), on Postgres 13 or
later. A killed run can't drop its databases; remove leftovers with
`psql "$TEST_PG_URL" -Atc "select format('drop database %I with (force);', datname) from pg_database where datname like 'tutorial\_multi\_tenant\_%'" | psql "$TEST_PG_URL"`.

| Variable          | Default outside production                          |
| ----------------- | --------------------------------------------------- |
| `DATABASE_URL`    | `postgres://bunavel:bunavel@localhost:5432/bunavel` |
| `APP_URL`         | `http://localhost:5173` (invitation links)          |
| `MAIL_FROM`       | `Acme <team@acme.dev>`                              |
| `RESEND_API_KEY`  | none: emails are printed to the console             |
| `AUTH_RATE_LIMIT` | `10` requests a minute on the strict routes         |

In production (`NODE_ENV=production`, read when the app starts) `DATABASE_URL`, `APP_URL` and
`RESEND_API_KEY` are required: the app refuses to start without them.

## Try it

```sh
curl -X POST localhost:3000/auth/signup -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","name":"Ada","password":"correct horse battery"}'
# {"user":{"id":"7f85e7d2-...","email":"ada@example.com","name":"Ada"},"token":"9jBj3bag5aN8..."}

curl -X POST localhost:3000/orgs -H "authorization: Bearer $ADA" \
  -H 'content-type: application/json' -d '{"name":"Acme"}'
# {"id":"799b9650-e668-4202-936f-6383488891cd","name":"Acme","role":"owner"}

curl -X POST localhost:3000/orgs/$ORG/invitations -H "authorization: Bearer $ADA" \
  -H 'content-type: application/json' -d '{"email":"bob@example.com","role":"member"}'
# The console prints the email with its link; Bob posts the token to /invitations/accept.
```

The tutorial walks through every route with real output.

## Docs

- [Tutorial: Multi-tenant SaaS backend](/docs/tutorials/multi-tenant-saas)
- [Authentication](/docs/security/authentication) and [Authorization](/docs/security/authorization)
- [Drizzle](/docs/data/drizzle), [Mail](/docs/application/mail), [Rate limiting](/docs/security/rate-limiting)
- [Guards](/docs/overview/guards) and [Deployment](/docs/deployment)
