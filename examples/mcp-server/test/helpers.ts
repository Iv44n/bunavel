import { request, type TestingModule } from 'bunavel/testing';

export const TOKEN = 'test-token-0123456789abcdef0123456789';
export const VERSION = '2026-07-28';

const testEnv = { MCP_TOKEN: TOKEN, MCP_ALLOWED_ORIGINS: 'https://app.example' };

/** Sets the test env, and returns a function that puts the previous values back. */
export function useTestEnv(): () => void {
  const previous = Object.fromEntries(Object.keys(testEnv).map((key) => [key, process.env[key]]));

  Object.assign(process.env, testEnv);

  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

let nextId = 1;

/** The per-request `_meta` of the current revision. */
export const meta = () => ({
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
});

/**
 * Sends a request the way a current client does: `_meta` in the body, mirrored in the
 * MCP-Protocol-Version, Mcp-Method and Mcp-Name headers. `headers` overrides any of them; an
 * empty value leaves the header out.
 */
export function mcp(
  app: TestingModule,
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const name = params.name ?? params.uri;

  const all: Record<string, string> = {
    authorization: `Bearer ${TOKEN}`,
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': VERSION,
    'mcp-method': method,
    ...(typeof name === 'string' ? { 'mcp-name': name } : {}),
    ...headers,
  };

  return request(app)
    .post('/mcp')
    .set(Object.fromEntries(Object.entries(all).filter(([, value]) => value !== '')))
    .send({ jsonrpc: '2.0', id: nextId++, method, params: { ...params, _meta: meta() } });
}
