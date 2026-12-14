# 33 · Rate limiting

`bunavel/throttler` with a global `ThrottlerGuard` and two named limits that both apply: a burst limit
(3 a second) and a sustained one (20 a minute). The login route is stricter through `@Throttle()` and always
counts by IP, the health check is exempt through `@SkipThrottle()`, clients that send an API key the app
issued are counted by that key, and an internal token skips limiting. Any other key is ignored: the
request counts by IP, so a client can't get a fresh bucket by inventing header values. With `REDIS_URL` set, counts live in Redis,
so every instance of the app shares them.

## Run it

```sh
bun src/main.ts                                    # counts in memory
REDIS_URL=redis://localhost:6379 bun src/main.ts   # counts in Redis, keys under sample_33_throttler:
bun test                                           # the Redis suite runs when TEST_REDIS_URL is set
```

`API_KEYS` lists the issued keys (comma-separated), counted per key from the `x-api-key` header.
`INTERNAL_TOKEN` sets the value of the `x-internal-token` header that skips every limit (compared in
constant time; empty means none).

## Try it

With `API_KEYS=k_live_1`, a made-up key shares the IP's bucket, while the issued key has its own:

```sh
for i in 1 2 3 4; do curl -s -o /dev/null -w '%{http_code} ' -H 'x-api-key: made-up' http://localhost:3000/cats; done
curl -s -o /dev/null -w '%{http_code}\n' -H 'x-api-key: k_live_1' http://localhost:3000/cats
```

```text
200 200 200 429
200
```

Four requests in a second; the fourth is refused:

```sh
for i in 1 2 3 4; do curl -i http://localhost:3000/cats; done
```

```text
HTTP/1.1 200 OK
ratelimit-limit: 3
ratelimit-remaining: 2
ratelimit-reset: 1
ratelimit-policy: 3;w=1, 20;w=60
[{"id":1,"name":"Tom"}]

HTTP/1.1 200 OK
ratelimit-limit: 3
ratelimit-remaining: 1
ratelimit-reset: 1
ratelimit-policy: 3;w=1, 20;w=60
[{"id":1,"name":"Tom"}]

HTTP/1.1 200 OK
ratelimit-limit: 3
ratelimit-remaining: 0
ratelimit-reset: 1
ratelimit-policy: 3;w=1, 20;w=60
[{"id":1,"name":"Tom"}]

HTTP/1.1 429 Too Many Requests
ratelimit-limit: 3
ratelimit-remaining: 0
ratelimit-reset: 1
ratelimit-policy: 3;w=1
retry-after: 1
{"statusCode":429,"message":"Too Many Requests"}
```

The login route allows one attempt a second (and five a minute):

```sh
for i in 1 2; do
  curl -X POST http://localhost:3000/auth/login -H 'content-type: application/json' \
    -d '{"email":"ada@example.com","password":"guess"}'
done
curl http://localhost:3000/health
```

```json
{"statusCode":401,"message":"Wrong email or password"}
{"statusCode":429,"message":"Too Many Requests"}
{"status":"ok"}
```

Behind a proxy, set `trustProxy` in `src/rate-limit.config.ts` so clients are told apart by their
forwarded address rather than all sharing the proxy's.

## Docs

- [Rate limiting](/docs/security/rate-limiting)
- [Redis](/docs/application/redis)
