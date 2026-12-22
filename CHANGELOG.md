# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While bunavel is at 0.x, a
minor release may include breaking changes.

## [Unreleased]

### Added

- **`@Static()` routes.** A GET route marked `@Static()` runs its handler once, while routes compile,
  and Bun sends the response from native code, with an ETag and 304s, without running JavaScript per
  request. It applies only when nothing else would run on the route (no guards, interceptors,
  middleware, request-scoped providers, header or media-type versioning, or request observers such
  as the logger module's access logs and telemetry); otherwise the route is served as usual. A
  `POST` or `@Sse()` route, a route with schemas, or a path with a `:param` or `*` fails at startup.
- **`enabled` option for `@Cron()`, `@Interval()` and `@Timeout()`.** With `enabled: false` a job is
  registered and its schedule checked at boot, but it isn't started and `runOnInit` doesn't run it, as
  in `@Cron('0 3 * * *', { enabled: process.env.JOBS === 'on' })`. `SchedulerRegistry.get(name)` can
  `start()` it later or `run()` it once. The default is `true`.

### Changed

- Routes with `:params` check the request path faster once any middleware is limited to some paths.
  The check no longer reads the URL when the params Bun read are plain, and splits the route
  template once instead of on every request.
- Middleware chains are built once per route, so a request allocates only each layer's `next()`.
- **Server-Sent Events use less CPU per event.** A stream enters its request's call once instead of
  at every event, writes an event as soon as the source yields it without waking its own loop, and
  splits data into lines only when it has line breaks. A 10-event stream takes about 10% less server
  CPU. What is sent, and when, is unchanged.

### Fixed

- **A finished `addTimeout()` job leaves `SchedulerRegistry`.** Each one stayed in `list()` for the
  life of the app, and adding its name again threw `already exists`. The job is now removed once it
  has fired and its callback has settled; the returned `ScheduledJob` keeps `lastRun` and
  `lastError`, and `start()` on it registers it again. `get(name)` therefore throws for a timeout
  that has finished. `@Timeout()` jobs stay registered. Shutdown also stops jobs that a callback
  starts while it is being waited for.

## [0.2.1] - 2026-12-21

### Added

- **Typed client: `bunavel/client` and `bunavel routes`.** `createClient<ApiRoutes>(baseUrl)` calls
  the app's own routes, as in `api.get('/users/:id', { params: { id } })`. Params, query and body
  are typed from the route's schemas (their input, which is what goes over the wire), and results
  from what the handler returns, as JSON. `bunavel routes` writes `ApiRoutes`, a map from each
  `'METHOD /path'` to its controller method, so changing a handler needs no regeneration;
  `--check` fails CI when the map is stale. Non-2xx answers reject with `ClientError`, whose
  `body` is typed as bunavel's error JSON (`ErrorBody`, with `issues` from a failed validation);
  `api.safe.get()` and the other `safe` calls resolve with `{ ok, data }` or
  `{ ok: false, status, error }` instead. Headers are checked against a headers schema the
  handler's `Ctx` names. Error statuses in a route's response schema map type the `safe` call's
  `error` by status. Multipart
  routes take `FormData`. `writeRouteTypes()` in `bunavel/client/generate` writes the map from a
  script. `Ctx` gains a type-only `'~schemas'` field that carries the schemas it names; the route
  decorators leave it out when they check a handler, so existing handlers compile as before.
- **`CronExpression` in `bunavel/schedule`.** Named schedules for `@Cron()` and `addCron()`, such as
  `@Cron(CronExpression.EVERY_5_MINUTES)` or `CronExpression.MONDAY_TO_FRIDAY_AT_9AM`. Every value is
  a plain 5-field expression. There are no sub-minute entries, since Bun's cron has no seconds field;
  `@Interval()` covers those.
- **Response schemas.** A route's `response` option takes a Standard Schema, or one per status
  code. The handler's value runs through it after every interceptor and the schema's output is
  sent, so fields it leaves out never reach the client; a value that fails answers 500 and logs
  the issues (`ResponseValidationError`). `@Serialize()` and `SerializeInterceptor` apply a schema
  at their place in the interceptor chain. OpenAPI documents response bodies from both. Routes
  without a schema compile as before.
- **`LocalDisk` in `bunavel/storage`.** A disk on the file system (`Bun.file`, `Bun.write`) with
  the S3 semantics of the other disks: atomic writes, ordered per key, keys confined to the root
  (no `..`, absolute paths or symlink escapes), and an ETag and content type kept for `stat()`.
  `presign()` makes HMAC-signed GET and HEAD URLs bound to their disk, which `StorageModule`
  serves with ranges and conditional requests.
- **`bunavel/http-client`.** `HttpClientModule` with a default client and named ones
  (`@InjectHttpClient()`), on `fetch`: a timeout per attempt, retries with backoff that honour
  `Retry-After` (idempotent methods by default, single-use bodies never), request and response
  interceptors, typed errors (`HttpStatusError`, `HttpTimeoutError`, `HttpNetworkError`, ...),
  Standard Schema validation of responses, cancellation that follows the current call, and client
  spans with `traceparent` (GenAI spans for model APIs). Only `http:` and `https:` URLs are fetched.
  `bunavel/http-client/testing` has `MockTransport`.
- **Route response caching.** `CacheInterceptor` from `bunavel/redis` caches GET and HEAD
  responses (status, content headers, body) in the app's `Cache`, per route, per controller or
  globally, tuned with `@CacheTTL()`, `@CacheKey()`, `@CacheTags()`, `@CacheVary()`,
  `@CacheAuthorized()` and `@NoCache()`. Only successful responses are stored, never those
  marked `no-store`, `private` or `no-cache`, setting cookies, varying on a header the key
  doesn't hold, or streamed. Requests with an Authorization or Cookie header, or a `ctx.user`,
  pass through unless the route opts in. HEAD reads the GET entry but never writes it. The
  key holds the host. Concurrent misses run the handler once. Entries live `http.ttl` (60 s)
  by default, and a stalled store is given up on after `http.timeout` (150 ms), then left
  alone for 5 s with one log line. Responses
  carry `X-Cache: HIT` or `MISS` (`http.header` renames or removes it).
- **Cache tags.** `cache.set(key, value, { ttl, tags })`, `cache.wrap(key, { ttl, tags }, fn)`
  and `cache.invalidateTags(tags)`, on the memory and Redis stores (a Redis set per tag,
  written and invalidated atomically, its members expiring with them). An invalidation while a
  `wrap()` computes wins, also from another process. A store without tag support fails with a
  clear error. Keys starting with `@tag:`, `@tagv:` and `@tagk:` are reserved. The Redis Lua
  scripts run by hash (`EVALSHA`); an app that never uses tags runs none.
- `cache.wrap(key, { timeout }, fn)` gives up on a store operation after `timeout` ms.
- `CacheModule.forRoot({ store })` also takes a `CacheStore` of your own.
- **JSON Web Tokens in `bunavel/auth`, on WebCrypto with no dependencies.** `JwtService` signs
  and verifies compact JWS tokens with HS256/384/512, RS256/384/512, PS256/384/512,
  ES256/384/512 and EdDSA (Ed25519). It checks `exp`, `nbf`, `iss`, `aud`, `sub`, `jti` and `typ`
  with a clock tolerance, takes `maxAge` and `requiredClaims`, and can validate the payload with a
  Standard Schema. Keys come as PEM, JWK, `CryptoKey` or `CryptoKeyPair`, and each is pinned to
  one algorithm. `kid` selects the key, so keys can be rotated. `alg: none`, `crit` extensions,
  algorithm confusion, non-canonical base64url, DER-encoded ECDSA signatures and oversized tokens
  are refused, and HMAC signatures are compared in constant time. A refused token throws a
  `JwtError`, a 401 with `WWW-Authenticate: Bearer error="invalid_token"`.
- **Remote key sets (JWKS).** `jwks` verifies against an identity provider's key set. The set is
  cached and revalidated in the background up to `staleMaxAge`, past which verifying waits for a
  fresh set. An unknown `kid` refetches it at most once per cooldown, and the response size and
  fetch time are capped. Several sets may publish the same `kid`; each is tried. A set can be
  bound to one `issuer`. When refreshing fails, the cached keys are kept for up to
  `maxStaleOnError` (default 24 hours, or `staleMaxAge` if longer; `Infinity` keeps them indefinitely), after which verifying
  fails closed with a `JwksError`. A 404 or 410 drops them at once, and the next lookup refetches without waiting for the
  cooldown. A set with more than 100 entries is refused, and a token without a `kid` is checked
  against at most 16 keys.
  `jwksPath` serves the app's own public keys as a JSON Web Key Set.
- **`JwtModule.forRoot()` / `forRootAsync()` and `jwtAuthenticator()`.** The authenticator reads
  `Authorization: Bearer` (or a cookie) into `ctx.user`, so `AuthGuard`, `@Public()`, `@Roles()`
  and the `Gate` work with JWTs.
- **`challenge` on `AuthModule` options and `Authenticator`.** It sets the error that `AuthGuard`,
  `@Roles()`, `@Can()`, `@HasPermission()` and `Gate.authorize(ctx)` throw when a request has no
  user. `jwtAuthenticator()` uses it to send RFC 6750 `WWW-Authenticate` challenges.
- **Authentication and authorization on GraphQL, WebSocket gateways and microservices.**
  `AuthGuard`, `@Roles()`, `@Can()`, `@HasPermission()` and the `Gate` work on resolvers (over HTTP
  and graphql-ws, subscriptions included), gateway upgrades and messages, and microservice
  handlers. `readHeader(ctx, name)` and `readCookie(ctx, name)` read credentials on any transport: a
  graphql-ws operation's `connectionParams`, a gateway's upgrade request, a message's headers or
  gRPC metadata. `jwtAuthenticator()` and Better Auth use them, and `jwtAuthenticator()`'s new
  `query` option reads a token from the URL of WebSocket upgrades. The `AuthContext` type names
  every transport's context.
- **A REPL: `bunavel repl` and `repl()` from `bunavel/repl`.** It boots the app without a server
  and opens an interactive session. The global scope has `get()`, `resolve()`, `select()`,
  `modules()` (`{ internal: true }` adds the framework's own module), `methods()`, `help()` and
  `app`, plus the app's module, provider and controller classes by name, so `get(UsersService)`
  needs no import. Top-level `await` works, a result that is a promise is printed once it
  settles, declarations last for the session, and TypeScript types are stripped.
  History is kept in `.bunavel_repl_history` and Tab completes names. `.exit`, Ctrl+D or Ctrl+C
  twice close the app, so shutdown hooks such as `onApplicationShutdown` run. `bunavel repl` runs
  `src/repl.ts` when there is one, else opens the module exported by `src/app.module.ts`, or the
  file you name. New projects' `.gitignore` lists the history file.

### Changed

- **An empty string result answers as `text/plain;charset=utf-8`.** Bun types a non-empty string
  as it sends it but left an empty one untyped, so `''` looked like no body at all (what a handler
  that returns nothing sends). A content type the handler set wins.
- **An `HttpException` from a gRPC handler answers with the matching status code**
  (google.rpc.Code's HTTP mapping) instead of `UNKNOWN`: 400 and 422 `INVALID_ARGUMENT`, 401
  `UNAUTHENTICATED`, 403 `PERMISSION_DENIED`, 404 `NOT_FOUND`, 408 and 504 `DEADLINE_EXCEEDED`, 409
  `ALREADY_EXISTS`, 429 `RESOURCE_EXHAUSTED`, 499 `CANCELLED`, 500 `INTERNAL`, 501 `UNIMPLEMENTED`
  and 503 `UNAVAILABLE`. Many gRPC retry policies retry `UNAVAILABLE` (and some
  `RESOURCE_EXHAUSTED` or `DEADLINE_EXCEEDED`), so a `ServiceUnavailableException` that clients
  used to see once may now be retried.
- **An `HttpException` on a gateway message carries its status and body.** Its `exception` frame
  is now the exception's body with `status: 'error'` and `statusCode`, as a microservice's error
  reply is: `{ status: 'error', statusCode: 403, message: 'Missing role' }`. The body's other
  fields come along (`code`, `error`, ...), and its `message` is kept as it is (an array included).
  Clients that match frames exactly will see the new fields.

### Fixed

- **Auth guards and the Gate off HTTP.** Before, a microservice message failed every auth guard with
  `Internal server error` (the authenticator read `ctx.headers`, which an `RpcContext` doesn't
  have); `Gate.authorize()`, `allows()` and `denies()` took a resolver's, gateway message's or
  microservice message's context for the user itself; `@HasPermission()` threw on resolvers and
  gateway messages; and a `jwtAuthenticator({ cookie })` failed on gateway messages.

- **`@Interval()` and `@Timeout()` reject delays the timer can't hold.** A delay over 2^31 - 1 ms
  (about 24.8 days), `Infinity` included, made an interval run every millisecond and a timeout run at
  once; an interval under 1 ms (`@Interval(0.5)`) also ran every millisecond. Both now fail boot, and
  `addInterval()` / `addTimeout()` throw. Use `@Cron()` for longer schedules and a delayed queue job
  for longer one-off delays.

- **The SQL webhook store no longer mistakes a broken connection for an empty database.** Any
  error reading the schema version (no permission, a lost connection) counted as version 0, so
  the store went on to create tables. Only a missing versions table counts as version 0 now; any
  other error fails `init()` (and `version()`) with a `WebhookSchemaError` naming the cause.

- **The SQL webhook store retries only lost creation races while migrating.** Every failed DDL
  statement was tried 5 times, so a permission or syntax error took longer to surface. Now only a
  Postgres creation race between instances booting together is retried; any other error fails at
  once as a `WebhookSchemaError`.

- **The SQL session store's `init()` runs once.** Calls at the same time, or after it finished,
  ran the table setup again. They now share one run, and a failed run is forgotten, so the next
  call tries again (a database that was down at boot).

- **The outbox works on SQLite older than 3.42.** Its clock used `unixepoch('subsec')`, which
  older SQLite reads as NULL, so migrating failed and the relay never found a due message. That
  can happen on macOS 13, where Bun uses the system SQLite. It now uses `julianday('now')`, like
  the session and idempotency stores. That clock also lost a millisecond about half the time; it
  now gives the exact millisecond. The version row in `bunavel outbox sql` output changes to
  match. No table changes, so existing databases need nothing.

## [0.2.0] - 2026-12-19

**bunavel 0.2.0 requires Bun 1.5.0 or later** and refuses to start on an older Bun. Run
`bun upgrade` before you update. The breaking changes are listed under Changed.

### Added

- **Request and response headers on HTTP server spans, and capture hooks (`tracing.capture`).**
  List the headers you want (`headers: { request: ['x-tenant'], response: ['cache-control'] }`):
  they become `http.request.header.<name>` / `http.response.header.<name>` string arrays.
  Nothing is captured by default, and names that aren't valid header names are refused at boot.
  `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `Sec-WebSocket-Protocol`,
  API-key and token headers (`x-apikey`, `x-csrftoken`) are always `[redacted]`, even when
  listed; other values are stripped of credentials and cut at 1024 characters. `onRequest` and
  `onResponse` hooks run inside the request's span, for anything else an app wants on it; an
  async `onResponse` delays its span's end by up to a second, and a span whose hook is still
  running at shutdown is dropped and counted in `stats.dropped`.
  Bodies are never captured automatically: they carry passwords, tokens and personal data no
  redactor finds reliably, so an app that wants one reads (and redacts) it in the hooks.
- **Database and Redis spans.** With `TelemetryModule`, queries through `bunavel/sql`,
  `bunavel/drizzle` and `bunavel/prisma` (on Bun.sql), `bunavel/typeorm` (TypeORM's query events)
  and `bunavel/mongoose` (the MongoDB driver's command monitoring), and commands through
  `bunavel/redis`, get CLIENT spans under the call they run in, with the OpenTelemetry database
  attributes (`db.system.name`, `db.namespace`, `db.query.summary`, `db.collection.name`,
  `db.operation.name`, `server.address`, `server.port`, `db.response.status_code`). `db.query.text`
  is sanitized by default (`instrument.db.queryText`: `'sanitized'`, `'raw'` or `false`); parameter
  values and Redis arguments are never recorded, nor a driver's error message (it quotes values)
  unless `queryText: 'raw'` or, for Redis, `errorMessages: true`: not on the query's span, and not
  where the same error (or one wrapping it as `cause` or `driverError`) is recorded again, on the
  span it propagates to or an unhandled-error span. Skip rules and `collapse` see a query's name,
  `db.query.summary` and `db.query.text`. Only queries inside a traced call are traced
  unless `requireParent: false`. No driver is patched, and without a tracer a query or command
  costs one check. `traceSql()` traces a `Bun.SQL` client you open yourself; RedisModule's client
  is now a `TracedRedisClient` (a `RedisClient` subclass). Mongoose spans are opt-in: set
  `monitorCommands: true` on `MongooseModule.forRoot()`. `db.query.text` is capped
  (`maxQueryTextLength`, 2048 by default) and bulk VALUES rows are collapsed to a count.
  Sanitizing is exact for Postgres, CockroachDB, MySQL, MariaDB, SQLite, SQL Server and Oracle
  at their default quoting settings (not SQL Server's `QUOTED_IDENTIFIER OFF` or Postgres'
  `standard_conforming_strings = off`); on any other system it fails closed, redacting the text from the first construct it can't
  classify.
- **`bunavel outbox migrate | status | sql`.** The outbox schema is now versioned, with a migrations
  table. `migrate` applies the versions a database is missing (a deploy step), `status` shows the
  version and tables and exits 1 when they're behind (CI), and `sql` prints the DDL, version record
  included, for your own migration tool. The same steps are exported as `migrateOutboxSchema()` and
  `outboxSchemaStatus()` from `bunavel/outbox`. An outbox created by 0.1.0 has no version record:
  run `bunavel outbox migrate` once (with `--table` / `--inbox-table` if you kept the old names)
  before booting with `ensureSchema` off.
- **Gzip for OTLP export (opt-in).** `compression: 'gzip'` in `OtlpOptions`, or
  `OTEL_EXPORTER_OTLP_COMPRESSION` / `OTEL_EXPORTER_OTLP_{TRACES,METRICS}_COMPRESSION` set to
  `gzip`, gzips OTLP trace and metric bodies, JSON and protobuf alike, with `Bun.gzipSync`, and
  sends `Content-Encoding: gzip`. The default stays `none`, as the OpenTelemetry specification
  has it, so nothing changes on the wire unless you turn it on. The option wins over the
  per-signal variable, which wins over the general one. A 512-span JSON batch shrinks about 13
  times; on the main thread gzip costs about 0.8 ms per batch, and with `worker: true` nearly
  nothing.
- **OTLP export in a Bun Worker (opt-in).** With `worker: true` in `OtlpOptions`, trace and metric
  export is encoded (and gzipped, if asked) and sent from a shared Bun Worker. The main thread only hands each
  batch over, at about 0.25 ms per 512 spans instead of 1.5 ms (JSON) or 6 ms (protobuf) to encode
  it there. Batching, retries with `Retry-After`, and the flush on `app.close()` work as before.
  The worker never keeps the process alive while idle. It sends what the main thread would. If it
  crashes, its batch goes out from the main thread at once, and a new worker is tried after a
  backoff (1 s, doubling to 60 s). An exporter that has been shut down sends from the main thread.
  Where it can't start (a `bun build` bundle or a `--compile` executable, which don't include its
  file), each batch, the first included, goes out from the main thread with one warning. In a
  benchmark where every request was exported and gzipped, throughput went from 67.2k to 76.4k req/s
  (JSON) and from 45.5k to 77.8k req/s (protobuf). The process used more CPU in total.
- `OtlpWorkerExporter` and the `OtlpExportSettings`, `OtlpProtocol` and `OtlpCompression` types are
  exported from `bunavel/telemetry`.
- **Tracing: repeated spans can be collapsed, and noisy spans skipped.** A run of identical
  sibling spans (same parent, name, kind and key attributes such as `db.query.text` or
  `http.route`), the N+1 query loop, now keeps its first 5 spans and folds the rest into one
  summary span with `bunavel.collapsed.*` counts, durations and errors. Failed spans, spans with
  events, links or children (a child started just after the span ended included), spans whose
  context was propagated or that other spans link to, and spans with no identifying attribute
  (only `db.system.name` and the like) are never folded. Opt-in:
  `tracing.collapse: true`, or `{ keep, keyAttributes, maxHeld, maxRuns }` (default keys
  `COLLAPSE_KEY_ATTRIBUTES`).
  `tracing.skip` takes matchers (`name`, `route`, `method`, `kind`, `attributes`) or functions,
  checked as a span starts, with no rules by default: a skipped span (a health check, an
  `OPTIONS` request) records nothing, the spans started directly under it are skipped too, and
  its context propagates unsampled, so a queue job or another service it calls is skipped by a
  parent-based sampler.
  `telemetry.stats` adds `collapsed`, `skipped`, `collapseRunsFull` and `collapseGraceCut`.
- **`@Span()` spans carry `code.function.name`** (`Class.method`). A static method's span is now
  named after its class (`Orders.load`; it was `Function.load`), and a method of an anonymous
  class `anonymous.method` (it was `Object.method`).
- **Error tracking in `bunavel/telemetry`.** An error recorded on a span now carries its whole
  cause chain in `exception.stacktrace` (`Caused by:` for `Error.cause`, `Aggregated error i of n:`
  for an `AggregateError`), bounded in depth and size, safe with cycles, and redacted like the
  message. `tracing.errors.sourceContext` (off by default) attaches the source lines around the
  top app frames, under the app's directory only, every string and template literal replaced
  with `[redacted]`, resolved through a bundle's source map where Bun leaves its frames
  unmapped, with OpenTelemetry's `code.*` attributes. Where the scanner can't tell strings
  from code it masks the line whole, and every line after it when it lost track; in a file
  that may hold JSX (`.jsx`, `.tsx`, `.js`) every line from the first tag on is masked. Uncaught exceptions are recorded as
  always-sampled ERROR spans: with no `uncaughtException` listener of the app's, bunavel prints
  the error and exits 1 as Bun would, once the span's export settles (up to a second); with one,
  it only watches. Unhandled rejections are recorded with
  `tracing.errors.unhandled: { rejections: true }`, the same way.
- **Spans and metrics for LLM calls (`bunavel/telemetry`).** `trace.fetch()` (and the patched
  global fetch) now recognizes the Anthropic Messages API, OpenAI Chat Completions, Responses and
  Embeddings, and Gemini `generateContent` / `streamGenerateContent`. Known hosts (Anthropic,
  OpenAI, Azure OpenAI and AI Foundry, the Gemini API, Vertex AI, Groq, DeepSeek, xAI, Mistral,
  Perplexity, Moonshot) name the provider; on other hosts, an OpenAI-compatible server or gateway
  is recognized by path when the request body looks like the API's. The client span is named
  `chat <model>` and carries the OpenTelemetry GenAI attributes (`gen_ai.provider.name`,
  `gen_ai.request.*`, `gen_ai.response.*`, `gen_ai.usage.*`), read from the request and response
  bodies. Response bodies pass through as your code reads them, nothing read ahead (a cancel still
  reaching the server), usage is taken from them on the way, and the span ends when the body does.
  With metrics on, LLM calls also record `gen_ai.client.inference.duration`, the token histograms
  and the token counters. Prompts and completions are recorded only with `genAi.captureContent`
  (or `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=SPAN_ONLY`), off by default. They are recorded
  close to as they are: clipped to a length, with only common credential patterns redacted, and
  secret-named keys redacted in tool arguments. This is not a security boundary: don't turn it on
  where prompts or responses may contain secrets or personal data. Add your own hosts with
  `genAi.endpoints`; turn it all off with `genAi: false`.

### Changed

- **Breaking: bunavel requires Bun 1.5.0 or later** (`"engines": { "bun": ">=1.5.0" }` on every
  package; Bun 1.4 is no longer supported). An app refuses to start on an older Bun:
  `Bunavel.create()`, `createApplicationContext()`, `createMicroservice()` and the testing module
  throw `bunavel needs Bun 1.5.0 or later`. Behaviour that follows from Bun 1.5:
  - **Uploads:** Bun now sets a multipart file's `File.type` from the part's `Content-Type`; from
    the file name's extension only when the client sends none or `application/octet-stream`, and
    always for active-content extensions (`.html`, `.htm`, `.shtml`, `.xhtml`, `.xht`, `.svg`,
    `.svgz`, `.xml`, `.xsl`, `.xslt`, `.js`, `.mjs`, `.cjs`). `UploadedFile({ types })` now checks
    two types, and both must match: `File.type`, and the type of the name's extension when Bun
    knows it. So `x.pdf` sent as `image/png` is still refused by `types: ['image/*']`, and a
    `.png` sent as `text/plain` is now refused too; a name with no extension, or one Bun doesn't
    know, is checked by the claimed type alone. A `File` without a type that Bun's own `FormData`
    sends arrives as `application/octet-stream`.
  - **Route params:** a `%` that doesn't start a valid escape now stays a `%` (`/u/%zz` gives
    `%zz`, it was `�`), in Bun.serve and in bunavel's in-process dispatch (`app.handle()`, the
    testing client) and middleware matching alike. A `:` inside a route segment no longer starts
    a parameter in Bun.serve either (`/files:batchGet/:id` has only `id`), as bunavel's own
    router already read it.
  - **Files:** a handler that returns a `Bun.file()` that doesn't exist, or is a directory,
    answers 404 (it was a 500, or a 200 for `HEAD`), and one that may not be read 403, served and
    through `app.handle()` alike.
  - **`bunavel build` makes a production build**, as Bun 1.5 does: `process.env.NODE_ENV` is
    `'production'` in the output whatever `NODE_ENV` is when you build, so a bundle or executable
    gets the app's production defaults wherever it runs. The new `--development` flag
    (`build.development`) makes a development build.
  - **Redis:** after a reconnect (also after `close()` and `connect()`), Bun's client goes back to
    the database of its last `SELECT` and subscribes its channels again. A Redis span's
    `db.namespace` now keeps that database across a reconnect (it went back to the URL's), and
    returns to the URL's only after `RESET`. `RedisPubSub` no longer re-subscribes from
    `onconnect`; `ready()` after a reconnect waits until Bun's subscribing again is confirmed.
    Subscribing on a RESP2 connection now fails in Bun. Bun keeps retrying a server that is
    silent, busy or at `maxclients`, so a command can wait almost 4 minutes before it fails;
    RedisModule's `healthTimeout` still bounds the boot check and `check()`, and a lower
    `maxRetries` makes commands fail sooner. A channel the server refuses when Bun restores it
    (an ACL change) is dropped and logged through `pubsub.logger`, once `CLIENT INFO` shows the
    refusal was this connection's and not another client's; `subscribe()` sends it again.
  - **`bunavel build --aot` and `--trim`:** the executable loads `.env` and `bunfig.toml` from its
    working directory, as a `--compile` one does (Bun 1.5 turns both off by default with AOT, and
    `bunfig.toml` with `--trim`; `bunavel build` turns them back on). The new `build.autoloadDotenv`
    and `build.autoloadBunfig` options (default `true`) turn either off. Under `--aot` a
    `bunfig.toml` `preload` doesn't run. `--aot` no longer needs a canary Bun, and is no
    longer marked experimental, since Bun 1.5 ships the compiler as stable. `--aot-harden` takes
    Bun 1.5's `bounds-checks` (with `proof-checks`, and the older `ignore-told-ranges`), and
    `--explain` its `forms` and `statistics` reports.
  - **`listen({ development })`** is unchanged: on unless `NODE_ENV=production`, though Bun 1.5's
    own default is production unless `--hot` or `--watch`. Set `NODE_ENV=production` when you
    deploy.
- **`error.type` of a thrown non-Error value.** On spans, as the `error.type` metric label, and
  as `exception.type`, a thrown plain object (one without a
  string `stack`) is now `Object` (it was `object`), whatever its `name` property says, which
  keeps the label's cardinality bounded. A thrown `null` is now `null` (it was `object`).
  Dashboards and alerts that match `error.type="object"` need updating.
- An unrecognised value in an `OTEL_EXPORTER_OTLP_*_PROTOCOL` variable (or a compression
  variable) logs one warning and is skipped: an unknown per-signal value gives way to the general
  variable, then to the default. `OtlpOptions.timeout` must be a finite positive number.
- `PeriodicMetricReader.shutdown()` runs once: a later `shutdown()` waits for the first one's last
  export within its own timeout (aborting it past that), `flush()` waits for it too, and `start()`
  after it does nothing. It also calls the exporter's new optional `shutdown()`.
- A second `BatchSpanProcessor.shutdown()` waits for the first one's flush within its own timeout
  (aborting the export in flight past it). Spans ending during the flush are still exported.
- When one exporter object exports both spans and metrics, its `shutdown()` is called once, after
  both pipelines have finished. An exporter's `shutdown()` is called once, at the end.
- Header names passed in `OtlpOptions.headers` are lower-cased, so a `Content-Type` or
  `Content-Encoding` given there is replaced by the real one instead of joined to it.
- **Breaking: every table bunavel creates is now prefixed `bunavel_`**, so none can clash with an
  app's own tables (an app's `sessions` or `locks` table, for one). Set the option shown to keep a
  table created by 0.1.0, or rename it. A store with default names refuses to boot when the
  database has its 0.1.0 table but not the new one, and names the option, instead of quietly
  starting on a new, empty table:

  | Module                  | 0.1.0                                                               | Now                                                                                | Option                |
  | ----------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------- |
  | Outbox                  | `outbox_messages`, `outbox_inbox` (`outbox_messages_keys` on MySQL) | `bunavel_outbox_messages`, `bunavel_outbox_inbox` (`bunavel_outbox_messages_keys`) | `table`, `inboxTable` |
  | Sessions (SQL store)    | `sessions`                                                          | `bunavel_sessions`                                                                 | `table`               |
  | Idempotency (SQL store) | `idempotency_keys`                                                  | `bunavel_idempotency_keys`                                                         | `table`               |
  | Locks (Postgres store)  | `locks` and its sequence                                            | `bunavel_locks`                                                                    | `table`               |
  | Webhooks                | `webhook_*`                                                         | `bunavel_webhook_*`                                                                | `prefix`              |
  | Workflows               | `workflow_*`                                                        | `bunavel_workflow_*`                                                               | `store.tablePrefix`   |

### Fixed

- When the CLI was started as `bun path/to/bin.ts` (bypassing the bin's `--no-env-file` shebang) and a default `.env` file exists, `bunavel start` now asks Bun itself which values it loaded from it (a short `bun` child process) instead of parsing the files separately. Before, a variable such as `B=x#y` or `J="a\nb"` in `.env`, which Bun reads differently from the old parser, could override the same variable from `--env-file`.
- Linear-time parsing where CodeQL found polynomial regexes: mail display names, storage keys and trailing-slash trims of configured URLs and paths.

## [0.1.0] - 2026-12-17

The first release. One package, `bunavel`, with an import path per module (`bunavel/sql`,
`bunavel/graphql` and so on) and every third-party library as an optional peer dependency.

### Added

- **Core.** Controllers, providers and modules with dependency injection: imports, exports, global
  and dynamic `forRoot()` modules, scopes, lifecycle events and an `inject()` function, using TC39
  standard decorators (no `reflect-metadata`, no `experimentalDecorators`).
- **HTTP.** Routes compiled at boot and served by `Bun.serve({ routes })`; middleware, guards,
  interceptors, exception filters and custom decorators; validation with any Standard Schema library
  (zod, valibot, arktype) with typed handlers; versioning, file uploads, static files, compression,
  cookies, sessions and server-sent events; multi-process HTTP apps with `Bunavel.cluster`.
- **WebSockets.** Gateways on Bun's WebSocket server (`bunavel/ws`).
- **Data.** `bunavel/sql` on `Bun.sql`, Redis and caching on `Bun.redis`, and integrations for
  Drizzle, Prisma, TypeORM and Mongoose.
- **Application.** Configuration, file storage (S3 included, on `Bun.S3Client`), mail,
  internationalization, queues, scheduled jobs on `Bun.cron`, events, CQRS and Inngest.
- **Security.** Authentication, authorization and permissions (including Better Auth), rate
  limiting, CORS, CSRF, security headers, and encryption and hashing.
- **Reliability.** Retries, timeouts and circuit breakers; idempotency keys, locks, an outbox and
  workflows; health checks; webhooks, sending and receiving; request cancellation.
- **GraphQL**, **OpenAPI**, and **microservices** over TCP, Redis, NATS, RabbitMQ, Kafka, MQTT
  and gRPC.
- **Observability.** Logging, tracing and metrics.
- **Testing.** `bunavel/testing` for `bun test`.
- **CLI.** `new`, `generate`, `start`, `build` and `info`, monorepo support, and bundling and
  single-file executables with `Bun.build`, plus `bunavel build --aot` for Bun's experimental
  ahead-of-time compiler.
- **Optional peers.** A module whose library isn't installed fails at startup with the command to
  run, such as `bunavel/mongoose needs mongoose: bun add mongoose`.
- Documentation, tutorials and samples.

[Unreleased]: https://github.com/faithfulojebiyi/bunavel/compare/v0.2.1...main
[0.2.1]: https://github.com/faithfulojebiyi/bunavel/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/faithfulojebiyi/bunavel/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/faithfulojebiyi/bunavel/releases/tag/v0.1.0
