/** Stateless revisions: every request carries its version in `_meta`. */
export const MODERN_VERSIONS = ['2026-07-28'];

/**
 * Earlier revisions, which open with an `initialize` handshake. Served for older clients.
 * 2025-03-26 is left out: it allowed JSON-RPC batches, which this server doesn't accept.
 */
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18'];

export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

/** The `_meta` keys MCP reserves for per-request and per-result protocol fields. */
export const META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
} as const;

export const SERVER_INFO = { name: 'helpdesk', version: '1.0.0' };

export const INSTRUCTIONS =
  'Helpdesk tools. Search tickets before acting on one, read a ticket in full before replying, ' +
  'and use the draft_reply prompt to write replies in the support team style.';
