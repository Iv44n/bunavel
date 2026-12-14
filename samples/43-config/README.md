# 43-config

Typed configuration with `bunavel/config`. Three config classes are validated against zod schemas
when the app boots: `AppConfig` reads variables under their own names, while `DbConfig`
(`registerAs('db', ...)`) and `MailConfig` (`defineConfig(..., { namespace: 'mail' })`) map their
variables onto a shape of their own. Services inject each class and get a typed, frozen object; a
missing or invalid variable stops boot with one error listing every problem. Values come from
`process.env`, which Bun fills from `.env` files on its own.

Docs: [Configuration](/docs/application/configuration) (`docs/content/docs/application/configuration.mdx`).

## Run

```sh
cp .env.example .env      # Bun loads .env, then .env.<NODE_ENV>, then .env.local
bun src/main.ts           # PORT from the config, 3000 by default
bun src/check-config.ts   # validate the environment without starting the app
```

`.env` files are read from the working directory, so run these from `samples/43-config`. Variables
already set in the environment win over the files.

## Try it

```sh
curl localhost:3000/settings
# {"statusCode":401,"message":"Invalid API key"}

curl localhost:3000/settings -H 'x-api-key: change-me-please'
# {"app":{"name":"Cats API","env":"development","features":["adoption","search"]},"db":{"host":"localhost:5432","database":"bunavel","poolMax":10},"mail":{"from":"Cats API <noreply@example.com>","sandbox":true}}

curl localhost:3000/settings/features/search
# {"feature":"search","enabled":true}
```

`/settings` is guarded by `ApiKeyGuard`, which compares the header with `API_KEY` from the config
in constant time. The response leaves out the key and the database password. The placeholder key
from `.env.example` works in development, and a `superRefine()` on the schema refuses it when
`NODE_ENV=production`.

An invalid environment stops boot before anything is served:

```sh
API_KEY=short PORT=abc bun src/main.ts
# ConfigValidationError: Invalid configuration for AppConfig:
#   PORT: Invalid input: expected number, received NaN
#   API_KEY: Too small: expected string to have >=10 characters
```

`check-config.ts` runs the same validation with `loadConfig()`, outside the container, and exits
with 1 when a class is invalid. Namespaced keys are prefixed:

```sh
DB_POOL_MAX=0 bun src/check-config.ts
# AppConfig: ok (PORT, NODE_ENV, APP_NAME, API_KEY, FEATURES)
# Invalid configuration for DbConfig:
#   db.poolMax: Too small: expected number to be >0
# MailConfig: ok (from, sandbox)
```

## Test

```sh
bun test
```

No service needed. The e2e test boots `AppModule.forRoot(env)` with a fixed environment instead of
`process.env`. The config tests cover parsing and defaults, freezing, the boot error and
`formatIssue`, and a unit test replaces `AppConfig` with `overrideProvider()`, which skips its
validation. `env-files.test.ts` runs `main.ts` and `check-config.ts` in a temp directory holding
`.env` and `.env.production`, to show that the file for the current `NODE_ENV` wins.
