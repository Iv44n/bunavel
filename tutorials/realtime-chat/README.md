# realtime-chat

A chat backend on a WebSocket gateway and Redis: rate-limited HTTP sign-up and sign-in, one-time
tickets for the WebSocket handshake, sign-out that closes the session's sockets on every instance, rooms
with message history in Redis streams, per-user limits on every event, presence per connection that
survives a crashed instance, typing indicators, and room broadcasts relayed between instances with
`RedisWsAdapter`. The tutorial that
builds it step by step is [Real-time chat backend](/docs/tutorials/realtime-chat)
(`docs/content/docs/tutorials/realtime-chat.mdx`).

## Run

```sh
cp .env.example .env          # REDIS_URL defaults to redis://localhost:6379, REDIS_PREFIX to chat
bun run start:dev             # http://localhost:3000, WebSocket at ws://localhost:3000/chat
```

In production (`NODE_ENV=production`) `REDIS_URL` is required.

## Try it

```sh
curl -s -X POST localhost:3000/auth/signup -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","name":"Ada","password":"correct horse battery"}'
# {"token":"-fJ8c9AZL-W4oIDkV6A_VNMxjRnECowTmrbv83-TuCo","user":{"id":"fdb9e7a2-6d5f-4725-8c46-3c565725d5ee","name":"Ada"}}

curl -s -X POST localhost:3000/auth/ticket -H "authorization: Bearer $TOKEN"
# {"ticket":"TkfcNQymRP4WiYTTHvOKxjwyXdMNqxkBjTg0d0cSmE8","expiresIn":30}
```

Then connect with `new WebSocket('ws://localhost:3000/chat?ticket=<ticket>')` (a ticket works once,
within 30 seconds) and send JSON frames:

```text
→ {"event":"join","data":{"room":"lobby"},"id":1}
← {"event":"join","data":{"room":"lobby","online":[{"id":"fdb9…","name":"Ada"}],"messages":[]},"id":1}
→ {"event":"say","data":{"room":"lobby","text":"Hi!"},"id":2}
→ {"event":"typing","data":{"room":"lobby","typing":true}}
→ {"event":"history","data":{"room":"lobby","limit":10,"before":"1797261424982-0"},"id":3}
```

Others in the room receive `message`, `typing` and `presence` events. `GET /rooms/:room` (with the bearer
token) returns who is online and the latest messages. `POST /auth/signout` closes the sockets the session
opened (code 4401) and voids its unused tickets.

## Test

```sh
TEST_REDIS_URL=redis://localhost:6379 bun test
```

The e2e tests use keys under `example_realtime_chat_<file>_<pid>:` and delete them afterwards; one of
them runs two instances on the same Redis. Without `TEST_REDIS_URL` they are skipped and only the
`InRoomGuard` and history-schema unit tests run.
