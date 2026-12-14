# 27-redis-pubsub

A cats API that announces its changes over Redis pub/sub with `bunavel/redis`. `CatsService`
publishes each created and deleted cat with `RedisPubSub.publishJson()`, and `ActivityService`
listens with `@OnRedisMessage(channel, { json: true })`, keeping a feed of what it heard. Every
instance of the app on the same Redis hears every other instance's events, and so does anything
else that publishes on the channels.

Docs: [Redis](/docs/application/redis) (`docs/content/docs/application/redis.mdx`), section
"Publish and subscribe".

## Run

```sh
REDIS_URL=redis://localhost:6379 bun src/main.ts
```

`REDIS_URL` defaults to `redis://localhost:6379`, and `PORT` to 3000. The cats are kept in memory;
the channels are `sample-27:cats:created` and `sample-27:cats:deleted`.

## Try it

```sh
curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom","age":3}'
# {"id":1,"name":"Tom","age":3}

curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Felix","age":2}'
# {"id":2,"name":"Felix","age":2}

curl -i -X DELETE localhost:3000/cats/2
# HTTP/1.1 204 No Content

# Anyone can publish on the channel: here, redis-cli stands in for another instance
redis-cli PUBLISH sample-27:cats:created '{"id":7,"name":"Garfield","age":5}'
# 1   (the number of subscribers that received it)

curl localhost:3000/activity
# [{"message":"Garfield (#7) arrived","channel":"sample-27:cats:created"},{"message":"cat #2 left","channel":"sample-27:cats:deleted"},{"message":"Felix (#2) arrived","channel":"sample-27:cats:created"},{"message":"Tom (#1) arrived","channel":"sample-27:cats:created"}]

curl localhost:3000/cats
# [{"id":1,"name":"Tom","age":3}]
```

Pub/sub delivers at most once: an instance that is disconnected when a message is published misses
it. Use a stream or a queue when every message matters.

## Test

```sh
bun test                                         # the unit test only
TEST_REDIS_URL=redis://localhost:6379 bun test   # the e2e tests too
```

The e2e tests also subscribe from code with `pubsub.subscribeJson()`, and publish as another
instance would; without `TEST_REDIS_URL` they are skipped. Pub/sub stores nothing in Redis, so there
is nothing to clean up.
