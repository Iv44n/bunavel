import { Injectable, inject } from 'bunavel';
import { z } from 'zod';
import {
  ErrorCode,
  JsonRpcMessage,
  McpError,
  errorResponse,
  type JsonRpcId,
  type JsonRpcResponse,
} from './json-rpc';
import {
  INSTRUCTIONS,
  LEGACY_VERSIONS,
  META,
  MODERN_VERSIONS,
  SERVER_INFO,
  SUPPORTED_VERSIONS,
} from './mcp.constants';
import { McpRegistry } from './mcp.registry';

type Params = Record<string, unknown>;

const NameParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});
const UriParams = z.object({ uri: z.string() });

const CAPABILITIES = { tools: {}, resources: {}, prompts: {} };

/** Freshness hints required on list and read results: lists change rarely, tickets often. */
const LIST_CACHE = { ttlMs: 60_000, cacheScope: 'private' };
const READ_CACHE = { ttlMs: 0, cacheScope: 'private' };

/**
 * The protocol, independent of the transport: one JSON-RPC message in, one response out
 * (`undefined` for a notification). Both the Streamable HTTP route and the stdio loop call
 * `handle()`.
 *
 * A request that carries `_meta["io.modelcontextprotocol/protocolVersion"]` is served
 * statelessly by the current revision. `initialize` (and requests without that `_meta`)
 * are served by the earlier, handshake-based revisions, so older clients keep working.
 */
@Injectable()
export class McpServer {
  private readonly registry = inject(McpRegistry);

  async handle(raw: unknown): Promise<JsonRpcResponse | undefined> {
    const message = JsonRpcMessage.safeParse(raw);

    if (!message.success) {
      return errorResponse(
        idOf(raw),
        new McpError(ErrorCode.InvalidRequest, 'Invalid JSON-RPC request'),
      );
    }

    const { id, method, params = {} } = message.data;

    // Notifications (initialized, cancelled) need no answer, and these tools finish at once.
    if (id === undefined) return undefined;

    try {
      const result = await this.dispatch(method, params);

      return {
        jsonrpc: '2.0',
        id,
        result: {
          resultType: 'complete',
          ...result,
          _meta: { ...(result._meta as Params | undefined), [META.serverInfo]: SERVER_INFO },
        },
      };
    } catch (error) {
      if (error instanceof McpError) return errorResponse(id, error);

      console.error(`[mcp] ${method} failed:`, error);

      return errorResponse(id, new McpError(ErrorCode.InternalError, 'Internal error'));
    }
  }

  private async dispatch(method: string, params: Params): Promise<Params> {
    if (method === 'initialize') return this.initialize(params);

    const modern = checkVersion(params);

    switch (method) {
      case 'server/discover':
        if (!modern) break;

        return {
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: CAPABILITIES,
          instructions: INSTRUCTIONS,
          ...LIST_CACHE,
        };
      case 'ping': // removed in the stateless revision
        if (modern) break;

        return {};
      case 'tools/list':
        return { tools: this.registry.listTools(), ...LIST_CACHE };

      case 'tools/call': {
        const { name, arguments: args } = parse(NameParams, params);

        return { ...(await this.registry.callTool(name, args)) };
      }

      case 'resources/list':
        return { resources: this.registry.listResources(), ...LIST_CACHE };
      case 'resources/templates/list':
        return { resourceTemplates: this.registry.listResourceTemplates(), ...LIST_CACHE };

      case 'resources/read': {
        const { uri } = parse(UriParams, params);

        return { contents: [this.registry.readResource(uri)], ...READ_CACHE };
      }

      case 'prompts/list':
        return { prompts: this.registry.listPrompts(), ...LIST_CACHE };

      case 'prompts/get': {
        const { name, arguments: args } = parse(NameParams, params);

        return { ...this.registry.getPrompt(name, args) };
      }
    }

    throw new McpError(ErrorCode.MethodNotFound, `Method not found: ${method}`);
  }

  /** The legacy handshake: agree on a version and describe the server. No session is kept. */
  private initialize(params: Params): Params {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0];

    return {
      protocolVersion,
      capabilities: CAPABILITIES,
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    };
  }
}

/** True for a request of the current revision; false for a legacy one (no version in `_meta`). */
function checkVersion(params: Params): boolean {
  const meta = (params._meta ?? {}) as Params;
  const version = meta[META.protocolVersion];

  if (version === undefined) return false;

  if (typeof version !== 'string' || !MODERN_VERSIONS.includes(version)) {
    throw new McpError(ErrorCode.UnsupportedProtocolVersion, 'Unsupported protocol version', {
      supported: SUPPORTED_VERSIONS,
      requested: version,
    });
  }

  if (typeof meta[META.clientCapabilities] !== 'object' || meta[META.clientCapabilities] === null) {
    throw new McpError(ErrorCode.InvalidParams, `Missing _meta["${META.clientCapabilities}"]`);
  }

  return true;
}

function parse<S extends z.ZodType>(schema: S, params: Params): z.output<S> {
  const result = schema.safeParse(params);

  if (!result.success) throw new McpError(ErrorCode.InvalidParams, z.prettifyError(result.error));

  return result.data;
}

function idOf(raw: unknown): JsonRpcId | undefined {
  const id = (raw as { id?: unknown } | null)?.id;

  return typeof id === 'string' || typeof id === 'number' ? id : undefined;
}
