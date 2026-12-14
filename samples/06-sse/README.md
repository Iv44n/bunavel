# 06 · Server-Sent Events

Push events to clients over one long HTTP response. `GET /notifications/stream` is an `@Sse()` async
generator that yields a `notification` event for every `POST /notifications` (optionally filtered by
topic), with keep-alives and a `retry` hint; it unsubscribes when the client disconnects.
`GET /notifications/countdown` is a finite stream, and `GET /notifications/hello` shows `sse()` on an
ordinary `@Get()` route.

## Run it

```sh
bun src/main.ts     # PORT defaults to 3000
bun test
```

In a browser: `new EventSource('/notifications/stream').addEventListener('notification', (e) => console.log(JSON.parse(e.data)))`.

## Try it

```sh
$ curl -si 'localhost:3000/notifications/countdown?from=2&delay=200'
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache
x-accel-buffering: no
Transfer-Encoding: chunked

:

event: tick
id: 2
data: {"n":2}

event: tick
id: 1
data: {"n":1}

event: done
data: liftoff
```

A live stream in one terminal:

```sh
$ curl -N 'localhost:3000/notifications/stream?topic=orders'
retry: 3000

event: notification
id: 1
data: {"id":1,"topic":"orders","message":"order #1 shipped","at":"2026-12-14T13:35:53.536Z"}
```

and publishes in another (the `chat` one is filtered out of that stream):

```sh
$ curl localhost:3000/notifications/stats
{"subscribers":1}
$ curl -X POST localhost:3000/notifications -H 'content-type: application/json' \
    -d '{"topic":"orders","message":"order #1 shipped"}'
{"id":1,"topic":"orders","message":"order #1 shipped","at":"2026-12-14T13:35:53.536Z"}
$ curl -X POST localhost:3000/notifications -H 'content-type: application/json' \
    -d '{"topic":"chat","message":"hi"}'
{"id":2,"topic":"chat","message":"hi","at":"2026-12-14T13:35:53.547Z"}
# after the stream's client disconnects
$ curl localhost:3000/notifications/stats
{"subscribers":0}
```

Validation runs before the stream starts, so a bad query is an ordinary JSON `400`:

```sh
$ curl 'localhost:3000/notifications/countdown?from=99'
{"statusCode":400,"message":"Validation failed","issues":[{"in":"query","path":"from","message":"Too big: expected number to be <=10"}]}
```

## What to look at

- `src/notifications/notifications.controller.ts`: `@Sse()` options (`keepAlive`, `retry`, `query`) and
  the message fields (`event`, `id`, `data`).
- `src/notifications/notifications.hub.ts`: the subscription waits on `ctx.signal`, so a disconnect ends
  it at once, and its `finally` unsubscribes.
- `test/notifications.e2e.test.ts`: finite streams through `request(app)`; the live stream through
  `app.handle()` with an `AbortController` playing the client.

## Docs

- [Server-Sent Events](/docs/http/server-sent-events)
- [Cancellation](/docs/fundamentals/cancellation)
