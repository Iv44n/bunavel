import { Controller, Delete, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { ThrottlerGuard } from 'bunavel/throttler';
import {
  ErrorCode,
  JsonRpcMessage,
  McpError,
  errorResponse,
  type JsonRpcResponse,
} from '../mcp/json-rpc';
import { McpServer } from '../mcp/mcp.server';
import { OriginGuard } from './guards/origin.guard';
import { checkMcpHeaders } from './mcp-headers';

/**
 * The HTTP status for a JSON-RPC error: 404 for an unknown method and 400 for a bad request, as
 * the Streamable HTTP transport specifies, and 500 for the server's own failures.
 */
function statusFor(code: number): number {
  if (code === ErrorCode.MethodNotFound) return 404;

  return code === ErrorCode.InternalError ? 500 : 400;
}

function reply(response: JsonRpcResponse): Response {
  return Response.json(response, {
    status: 'error' in response ? statusFor(response.error.code) : 200,
  });
}

/**
 * The Streamable HTTP transport: one MCP endpoint, every message its own POST, each answered
 * with a single JSON response. There are no sessions and no GET stream in the current revision.
 */
@Controller('/mcp')
export class McpController {
  private readonly server = inject(McpServer);

  // Origin first, then the rate limit (per IP), then the token.
  @Post('/')
  @UseGuards(OriginGuard, ThrottlerGuard, AuthGuard)
  async post(ctx: Ctx<'/'>) {
    let raw: unknown;

    try {
      raw = JSON.parse(await ctx.req.text());
    } catch {
      return reply(errorResponse(undefined, new McpError(ErrorCode.ParseError, 'Parse error')));
    }

    const message = JsonRpcMessage.safeParse(raw);

    // Not a request or notification (a batch, a response): the server answers Invalid Request.
    if (!message.success) return reply((await this.server.handle(raw))!);

    if (message.data.id === undefined) {
      await this.server.handle(raw);

      return new Response(null, { status: 202 });
    }

    try {
      checkMcpHeaders(ctx.headers, message.data);
    } catch (error) {
      if (error instanceof McpError) return reply(errorResponse(message.data.id, error));

      throw error;
    }

    return reply((await this.server.handle(raw))!);
  }

  /** Earlier revisions opened a stream with GET and ended sessions with DELETE. */
  @Get('/')
  @UseGuards(OriginGuard)
  get() {
    return methodNotAllowed();
  }

  @Delete('/')
  @UseGuards(OriginGuard)
  remove() {
    return methodNotAllowed();
  }
}

function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: 'POST' } });
}
