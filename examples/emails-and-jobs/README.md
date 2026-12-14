# Emails and background jobs

The finished app of the [Emails and background jobs](/docs/tutorials/emails-and-jobs) tutorial
(`docs/content/docs/tutorials/emails-and-jobs.mdx`). `POST /users` stores a user in SQLite and
answers at once; the `mail` queue's worker sends a React Email welcome. Every day at 08:00 UTC a
`@Cron` job plans the previous day's digest on the `digest` queue, which fans out one job per
subscriber. Emails carry signed one-click unsubscribe links, and sign-ups are rate limited per IP in
Redis.

## Run it

Needs Redis (`docker run -d -p 6379:6379 redis:7`). Copy `.env.example` to `.env` to change settings;
everything has a development default.

```sh
bun run start:dev            # http://localhost:3000; mail is printed unless RESEND_API_KEY is set
bun run digest 2026-12-14    # queue a day's digest now (default: yesterday, UTC)
bun test                     # unit tests; TEST_REDIS_URL=redis://localhost:6379 bun test for all
bun run build && NODE_ENV=production bun dist/main.js
```

In production (`NODE_ENV=production`) the app refuses to start without `APP_URL`,
`UNSUBSCRIBE_SECRET` (32+ characters) and `RESEND_API_KEY`.

## Try it

```sh
curl -X POST localhost:3000/users -H 'content-type: application/json' \
  -d '{"name":"Ada","email":"ada@example.com"}'
# {"user":{"id":1,"name":"Ada","email":"ada@example.com","createdAt":"2026-12-14T14:56:40.673Z"},"welcomeJobId":"1"}
# The app prints:
# [bunavel:mail] log-1 from=Acme <hello@example.com> to=Ada <ada@example.com> subject="Welcome to Acme, Ada" [html 4.0 kB; text]

curl -X POST localhost:3000/users -H 'content-type: application/json' \
  -d '{"name":"Ada","email":"ada@example.com"}'
# {"statusCode":409,"message":"That email is already signed up"}

bun run digest 2026-12-14
# Queued the digest for 2026-12-14 (job digest-2026-12-14)
# The app prints one line per subscriber:
# [bunavel:mail] log-4 from=Acme <hello@example.com> to=Grace <grace@example.com> subject="Your Acme digest for 2026-12-14" [html 3.9 kB; text]
```

The sixth sign-up from one IP within an hour answers `429 Too Many Requests` with `Retry-After`.

## Tests

Without `TEST_REDIS_URL`, the config, signed-link and `DigestService` tests run (14 tests) and the
Redis suites are skipped. With it, the whole app runs against Redis under a key prefix of its own per
run, deleted afterwards: the welcome email, concurrent sign-ups, refused names leaving no account,
forged tokens, one-click unsubscribe, the rate limit, the digest fan-out and its deduplication, and
the cron job's schedule.

## Docs

- [Queues](/docs/application/queues)
- [Mail](/docs/application/mail)
- [Task scheduling](/docs/application/task-scheduling)
- [Rate limiting](/docs/security/rate-limiting)
