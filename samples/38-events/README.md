# 38-events

A cats API that announces what happens to its cats with `EventEmitter` from `bunavel/events`, and
two features that listen without the cats service knowing about them. `NotificationsListener`
listens for exact names and for `cat.vet.*`; `AuditListener` logs every `cat.**` event and counts
the `cat.*` ones in an `async: true` listener. The event payloads are typed through the app's
`Register` interface (`src/events.d.ts`), and adopting a cat uses `emitAsync()` to wait for an
async listener before answering.

Docs: [Events](/docs/application/events) (`docs/content/docs/application/events.mdx`).

## Run

```sh
bun src/main.ts
```

`PORT` defaults to 3000. Everything is kept in memory.

## Try it

```sh
curl -X POST localhost:3000/cats -H 'content-type: application/json' -d '{"name":"Tom"}'
# {"id":1,"name":"Tom"}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"owner":"Ann"}'
# {"id":1,"name":"Tom","owner":"Ann"}

curl -X POST localhost:3000/cats/1/vet-visits -H 'content-type: application/json' \
  -d '{"kind":"checkup","vet":"Dr. Lee"}'
# {"id":1,"name":"Tom","owner":"Ann"}

curl localhost:3000/notifications
# ["Tom is looking for a home","Congratulations Ann, Tom is yours","Tom had a checkup with Dr. Lee"]

# cat.** saw all three events; cat.* only cat.created and cat.adopted (one segment).
curl localhost:3000/audit
# {"entries":[{"seq":1,"event":"cat.created","catId":1},{"seq":2,"event":"cat.adopted","catId":1},
#   {"seq":3,"event":"cat.vet.checkup","catId":1}],"counts":{"cat.created":1,"cat.adopted":1}}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"owner":"Bo"}'
# {"statusCode":409,"message":"Tom already has a home"}
```

## Test

```sh
bun test
```

The e2e test drives the API and reads both listeners' results, waiting for the async counter with
`events.idle()`. The unit test builds only `EventsModule` and `AuditListener`, emits directly, and
checks which names each wildcard matches with `listenerCount()`. No service is needed.
