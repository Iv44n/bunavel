# 26-cache

A cats API whose lookups go through `Cache` from `bunavel/redis`. `CatsService.findOne()` wraps a
slow repository call in `cache.wrap()`, so the first read takes 100 ms and the next ones come from
the cache; updates and deletes invalidate the key with `cache.del()`. The cache lives in process
memory by default and in Redis when `REDIS_URL` is set: `AppModule.forRoot()` picks the store, and
the service doesn't change.

Docs: [Caching](/docs/application/caching) (`docs/content/docs/application/caching.mdx`) and
[Redis](/docs/application/redis).

## Run

```sh
bun src/main.ts                                  # memory cache
REDIS_URL=redis://localhost:6379 bun src/main.ts  # Redis cache, keys prefixed with sample-26:
```

`PORT` defaults to 3000. The cats themselves are kept in memory, behind a repository that waits
100 ms per lookup to stand in for a slow database.

## Try it

The `x-cache` header says whether a read came from the cache. The output is the same with both
stores.

```sh
curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
# {"id":1,"name":"Tom","age":3}

curl -i localhost:3000/cats/1   # first read: 0.11 s
# x-cache: miss
# {"id":1,"name":"Tom","age":3}

curl -i localhost:3000/cats/1   # second read: 0.01 s
# x-cache: hit
# {"id":1,"name":"Tom","age":3}

curl -X PATCH localhost:3000/cats/1 -H 'content-type: application/json' -d '{"age":4}'
# {"id":1,"name":"Tom","age":4}

curl -i localhost:3000/cats/1   # the update invalidated the cached cat
# x-cache: miss
# {"id":1,"name":"Tom","age":4}
```

## Test

```sh
bun test                                              # memory cache and unit test
TEST_REDIS_URL=redis://localhost:6379 bun test        # the Redis cache too
```

The same e2e suite runs against both stores. The Redis run prefixes its keys with
`sample_26_cache:<random id>:` and deletes them afterwards; without `TEST_REDIS_URL` it is skipped. The unit
test shows that ten concurrent misses for one key load it once.
