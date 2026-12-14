# MCP server

A helpdesk [Model Context Protocol](https://modelcontextprotocol.io) server: tools to search, read,
reply to and close tickets, tickets as resources (`helpdesk://tickets/{id}`), a reply-guidelines
resource and a `draft_reply` prompt. It speaks the current stateless revision (`2026-07-28`) and
still answers `initialize` from clients on `2025-11-25` and `2025-06-18`, over two transports:

- **stdio** (`src/stdio.ts`): an MCP client launches the process and talks over stdin/stdout.
- **Streamable HTTP** (`src/main.ts`): `POST /mcp`, with `Origin` validation, a per-IP rate limit
  and a pre-shared bearer token (not the MCP OAuth authorization flow).

The protocol is implemented in `src/mcp/` with no SDK. The step-by-step tutorial is
[MCP server](/docs/tutorials/mcp-server).

## Run it

```sh
bun install
bun run start:stdio        # stdio
bun run start:dev          # Streamable HTTP on http://127.0.0.1:3000/mcp
bun test
```

| Variable              | Default                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `MCP_TOKEN`           | 32+ characters, required in production; development falls back to `dev-mcp-token` with a warning |
| `MCP_ALLOWED_ORIGINS` | none (browser requests with an `Origin` get a 403)                                               |
| `MCP_RATE_LIMIT`      | `300` calls a minute per client IP                                                               |
| `HOST`, `PORT`        | `127.0.0.1`, `3000`                                                                              |

To use it from an MCP client over stdio, configure the command `bun` with the argument
`/absolute/path/to/tutorials/mcp-server/src/stdio.ts`, or build an executable with
`bun run build:stdio` and point the client at `dist/helpdesk-mcp`.

## Try it

```sh
curl 127.0.0.1:3000/mcp -H 'authorization: Bearer dev-mcp-token' \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: tools/call' -H 'mcp-name: search_tickets' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_tickets","arguments":{"status":"open"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

```text
{"jsonrpc":"2.0","id":2,"result":{"resultType":"complete","content":[{"type":"text","text":"T-1001 [open, high] Cannot log in after password reset\nT-1003 [open, urgent] Export to CSV times out"}],"structuredContent":{"tickets":[...]},"_meta":{"io.modelcontextprotocol/serverInfo":{"name":"helpdesk","version":"1.0.0"}}}}
```

## Where to look

- `src/mcp/mcp.server.ts`: JSON-RPC dispatch, version handling, `server/discover`.
- `src/mcp/mcp.registry.ts`: tools, resources and prompts from zod schemas.
- `src/helpdesk/helpdesk.mcp.ts`: what the helpdesk registers.
- `src/http/`: the Streamable HTTP transport; `src/mcp/stdio.transport.ts`: stdio.

Docs: [Controllers](/docs/overview/controllers), [Guards](/docs/overview/guards),
[Standalone applications](/docs/standalone-applications).
