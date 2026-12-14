import { ErrorCode, McpError, type JsonRpcMessage } from '../mcp/json-rpc';
import { META, MODERN_VERSIONS, SUPPORTED_VERSIONS } from '../mcp/mcp.constants';

/** The body field each method mirrors in the `Mcp-Name` header. */
const NAME_FIELD: Record<string, 'name' | 'uri'> = {
  'tools/call': 'name',
  'prompts/get': 'name',
  'resources/read': 'uri',
};

/** `=?base64?...?=` marks a header value that couldn't be sent as plain ASCII. */
function decode(value: string): string {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value)?.[1];

  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8');
}

function mismatch(message: string): McpError {
  return new McpError(ErrorCode.HeaderMismatch, `Header mismatch: ${message}`);
}

/**
 * Checks the HTTP headers that mirror the JSON-RPC body. Intermediaries may route on the
 * headers while the server acts on the body, so the two must agree.
 */
export function checkMcpHeaders(headers: Headers, message: JsonRpcMessage): void {
  const { method, params = {} } = message;
  const header = headers.get('mcp-protocol-version');
  const meta = (params._meta ?? {}) as Record<string, unknown>;
  const version = meta[META.protocolVersion];

  // The legacy handshake comes before any version is agreed.
  if (method === 'initialize') return;

  if (header === null) throw mismatch('the MCP-Protocol-Version header is missing');

  if (!SUPPORTED_VERSIONS.includes(header)) {
    throw new McpError(ErrorCode.UnsupportedProtocolVersion, 'Unsupported protocol version', {
      supported: SUPPORTED_VERSIONS,
      requested: header,
    });
  }

  // A legacy client puts the version in the header only.
  if (version === undefined) {
    if (!MODERN_VERSIONS.includes(header)) return;

    throw new McpError(ErrorCode.InvalidParams, `Missing _meta["${META.protocolVersion}"]`);
  }

  if (header !== version) throw mismatch('MCP-Protocol-Version does not match the body');

  if (headers.get('mcp-method') !== method) throw mismatch('Mcp-Method does not match the body');

  const field = NAME_FIELD[method];

  if (field) {
    const name = headers.get('mcp-name');

    if (name === null || decode(name) !== params[field]) {
      throw mismatch('Mcp-Name does not match the body');
    }
  }
}
