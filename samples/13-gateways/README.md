# 13 · WebSocket gateways

A chat server on a WebSocket gateway. A guard checks a token on the upgrade (an HTTP 401 refuses the
handshake), clients join rooms and talk in them over Bun's native pub/sub, message guards check room
membership and roles, and zod schemas validate every message. An HTTP route next to the gateway reads
room sizes through the injectable `WsServer`.

## Run it

```sh
bun src/main.ts        # PORT defaults to 3000
bun test               # e2e tests with a real WebSocket client (connectWs from bunavel/testing)
```

Three tokens are built in (`src/auth/users.service.ts`): `alice-token`, `bob-token` and
`admin-token` (the only admin). Pass one as `Authorization: Bearer <token>` or `?token=<token>`.

## Try it

Without a token the upgrade is refused before any connection opens:

```sh
$ curl -i -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' http://localhost:3000/chat
HTTP/1.1 401 Unauthorized
...
{"statusCode":401,"message":"A valid token is required"}
```

A client that connects with `new WebSocket('ws://localhost:3000/chat?token=alice-token')` and sends a
few messages sees this (`→` sent, `←` received):

```text
← {"event":"welcome","data":{"user":"alice"}}
→ {"event":"join","data":{"room":"lobby"},"id":1}
← {"event":"join","data":{"room":"lobby","members":1},"id":1}
→ {"event":"say","data":{"room":"lobby","text":"hello"},"id":2}
← {"event":"say","data":{"room":"lobby","from":"alice","text":"hello","at":"2026-12-14T13:30:06.041Z"},"id":2}
→ {"event":"history","data":{"room":"lobby"},"id":3}
← {"event":"history","data":{"room":"lobby","from":"alice","text":"hello","at":"2026-12-14T13:30:06.041Z"},"id":3}
← {"event":"history","id":3,"done":true}
→ {"event":"say","data":{"room":"kitchen","text":"hi"},"id":4}
← {"event":"exception","data":{"status":"error","message":"Forbidden resource"},"id":4}
→ {"event":"join","data":{"room":"Bad Room"},"id":5}
← {"event":"exception","data":{"status":"error","message":"Validation failed","issues":[{"in":"body","path":"room","message":"Use lowercase letters, digits and dashes"}]},"id":5}
```

Other members of `lobby` get `{"event":"said","data":{...}}` for each message; the sender gets the
stored message as its reply instead. `history` streams one reply per message and ends with
`done: true`. `announce` works only with `admin-token` and reaches every member of the room.

The HTTP side shares the app's server:

```sh
$ curl http://localhost:3000/rooms/lobby
{"room":"lobby","members":0,"messages":1}
```

## Where to look

- `src/chat/chat.gateway.ts`: the gateway, its rooms and its message guards.
- `src/auth/auth.guard.ts`: the upgrade guard; what it sets on `ctx.user` stays on the connection
  (`client.user`), typed by the `Register` augmentation in `src/auth/interfaces/`.
- `src/chat/guards/`: `InRoomGuard` (reads the raw data) and `RolesGuard` (reads `@Roles()` metadata).

Docs: [Gateways](/docs/websockets/gateways), [Guards](/docs/websockets/guards),
[Validation](/docs/websockets/validation).
