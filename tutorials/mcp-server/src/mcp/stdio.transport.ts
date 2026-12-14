import { ErrorCode, McpError, errorResponse } from './json-rpc';
import type { McpServer } from './mcp.server';

type Write = (line: string) => void;

/**
 * The stdio transport: one JSON-RPC message per line on stdin, one per line on stdout. Requests
 * are answered as they finish, so a slow one doesn't hold up the next. Resolves once stdin
 * closes (the client's shutdown signal) and every answer has been written.
 *
 * Nothing else may write to stdout: log to stderr (`console.error`).
 */
export async function serveStdio(
  server: McpServer,
  lines: AsyncIterable<string> = console,
  write: Write = (line) => process.stdout.write(line),
): Promise<void> {
  const pending = new Set<Promise<void>>();

  for await (const line of lines) {
    if (!line.trim()) continue;

    const task = respond(server, line, write).finally(() => pending.delete(task));

    pending.add(task);
  }

  await Promise.all(pending);
}

async function respond(server: McpServer, line: string, write: Write): Promise<void> {
  let message: unknown;

  try {
    message = JSON.parse(line);
  } catch {
    write(
      `${JSON.stringify(errorResponse(undefined, new McpError(ErrorCode.ParseError, 'Parse error')))}\n`,
    );

    return;
  }

  const response = await server.handle(message);

  // JSON.stringify escapes newlines inside strings, so each message stays on one line.
  if (response) write(`${JSON.stringify(response)}\n`);
}
