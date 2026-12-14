# AI chat backend

A chatbot over each user's notes. Users save notes through a REST API and ask questions in a chat;
the model searches and reads the notes through tools, and the reply streams back as Server-Sent
Events (`delta`, `tool_call`, `tool_result`, `done`). The model sits behind the `ChatModel`
interface: the app ships `ScriptedChatModel`, which needs no API key, and a real provider is one
more subclass bound in `src/chat/chat.module.ts`.

The step-by-step tutorial is [AI chat backend](/docs/tutorials/ai-chat).

## Run it

```sh
bun install
bun run start:dev          # http://127.0.0.1:3000
bun test
```

| Variable             | Default                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `API_TOKENS`         | required in production (tokens of 24+ characters); development falls back to `dev-token-ada:ada,dev-token-grace:grace` with a warning |
| `CHAT_WORD_DELAY_MS` | `30` (the scripted model's pause between words)                                                                                       |
| `HOST`, `PORT`       | `127.0.0.1`, `3000`                                                                                                                   |

## Try it

```sh
curl -X POST 127.0.0.1:3000/notes -H 'authorization: Bearer dev-token-ada' \
  -H 'content-type: application/json' \
  -d '{"title":"Office wifi","body":"The guest network is Acme-Guest and the password is sunflower-42."}'
curl -N -X POST 127.0.0.1:3000/chat -H 'authorization: Bearer dev-token-ada' \
  -H 'content-type: application/json' -d '{"message":"What is the guest wifi password?"}'
```

```text
event: tool_call
data: {"id":"call_9d2d1ef0-...","name":"search_notes","input":{"query":"What is the guest wifi password?"}}
...
event: done
data: {"conversationId":"5ea3fd2d-39aa-421a-8b81-f6cc54725869","steps":3}
```

## Where to look

- `src/chat/chat.service.ts`: the agent loop, with its step limit, tool errors fed back, one turn
  at a time per conversation (409), a per-reply timeout and an error event when the model fails.
- `src/chat/tools/note-tools.ts`: tools scoped to the signed-in user.
- `src/chat/chat.controller.ts`: `sse()` from a `POST` route, after validation.
- `test/chat.service.test.ts`: a fake model, and a model that asks for another user's note.

Docs: [Server-Sent Events](/docs/http/server-sent-events), [Authentication](/docs/security/authentication),
[Rate limiting](/docs/security/rate-limiting).
