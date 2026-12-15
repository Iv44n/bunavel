# 53 · Inngest

A users API that hands each sign-up's onboarding to Inngest. `OnboardingFunctions` is an ordinary
provider whose `@InngestFunction()` methods become Inngest functions: `onboard-user` sends a welcome
mail, then waits up to three days for the user's activation event before sending tips (or a nudge),
and `weekly-reminders` runs on a cron. The events are zod-typed `eventType()`s registered in
`Register`, so `inject(Inngest).send()` accepts only those names and validates their data.

## Run it

```sh
bunx inngest-cli@latest dev -u http://localhost:3000/api/inngest   # the Inngest dev server (UI on :8288)
INNGEST_DEV=1 bun src/main.ts    # the API on PORT (default 3000), serving /api/inngest
bun test                         # runs the functions in-process, no dev server needed
```

Without `INNGEST_DEV=1` the SDK runs in cloud mode, which needs `INNGEST_SIGNING_KEY` and
`INNGEST_EVENT_KEY`. The tests use `bunavel/inngest/testing` (on `@inngest/test`), which runs a
function's real handler with its real providers and lets a test mock the steps that would wait on
Inngest. One more test runs the whole loop through a real dev server when `TEST_INNGEST_DEV_URL`
is set (plus `TEST_INNGEST_APP_HOST=host.docker.internal` when the dev server runs in Docker).

## Try it

```sh
$ curl -X POST localhost:3000/users -H 'content-type: application/json' -d '{"email":"ada@example.com"}'
{"id":"u_1","email":"ada@example.com","activated":false}

$ curl -X POST localhost:3000/users -H 'content-type: application/json' -d '{"email":"nope"}'
{"statusCode":400,"message":"Validation failed","issues":[{"in":"body","path":"email","message":"Invalid email address"}]}

$ curl -X POST localhost:3000/users/u_1/activate
{"id":"u_1","email":"ada@example.com","activated":true}

$ curl localhost:3000/users/u_7
{"statusCode":404,"message":"User u_7 not found"}

$ curl localhost:3000/api/inngest
{"extra":{"native_crypto":true},"has_event_key":false,"has_signing_key":false,"function_count":2,"mode":"dev","schema_version":"2024-05-24"}
```

With the dev server running, the UI shows the `onboard-user` run for `u_1`: the welcome step, the
wait that the activation event resumed, and the tips step.

## Where to look

- `src/onboarding/onboarding.events.ts`: `eventType()` with zod schemas, and the `Register` entry.
- `src/onboarding/onboarding.functions.ts`: `step.run()`, `step.waitForEvent()` with `match`,
  `NonRetriableError` and a `cron()` trigger, in methods that use injected services.
- `src/users/users.service.ts`: `send()` with a plain payload and with `eventType().create()`.
- `test/onboarding.functions.test.ts`: `testInngestFunction()` with mocked waits, `calls` and
  `result`.

Docs: [Inngest](/docs/application/inngest),
[Testing Inngest functions](/docs/application/inngest/testing),
[Inngest Connect](/docs/application/inngest/connect).
