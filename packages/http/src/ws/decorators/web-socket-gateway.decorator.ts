import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import type { GatewayDef, GatewayOptions } from '../interfaces/gateway-options.interface';
import { GATEWAY } from '../ws.constants';

/**
 * Validates one allowlist entry and returns its normalized `scheme://host[:port]`. Only exact
 * http(s) origins can match what a browser sends; anything else (wildcards, wss://, app schemes
 * like capacitor:// with opaque origins) needs a function policy.
 * @internal
 */
export function normalizeAllowedOrigin(entry: unknown, path: string): string {
  const url = typeof entry === 'string' && URL.canParse(entry) ? new URL(entry) : undefined;
  const exact =
    url !== undefined &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password &&
    !/[*,]/.test(url.hostname);
  if (!url || !exact || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error(
      `@WebSocketGateway('${path}'): origin entry ${JSON.stringify(entry)} must be an exact http(s) origin like 'https://app.example.com'; ` +
        'use a function policy for wildcards or other schemes',
    );
  }
  return url.origin;
}

const COMPRESSORS = new Set([
  'disable',
  'shared',
  'dedicated',
  '3KB',
  '4KB',
  '8KB',
  '16KB',
  '32KB',
  '64KB',
  '128KB',
  '256KB',
]);

/** perMessageDeflate: a boolean, or `{ compress?, decompress? }` of booleans or Bun's compressor names. */
function checkDeflate(value: unknown, path: string): void {
  if (value === undefined || typeof value === 'boolean') return;
  const fail = (why: string): never => {
    throw new Error(
      `@WebSocketGateway('${path}'): perMessageDeflate ${why}. Use true/false or { compress?, decompress? } with true, false, 'shared', 'dedicated', 'disable' or a size '3KB'...'256KB'`,
    );
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(`must be a boolean or an object, got ${JSON.stringify(value)}`);
  for (const [k, v] of Object.entries(value as object)) {
    if (k !== 'compress' && k !== 'decompress') fail(`has an unknown key '${k}'`);
    if (!(
      v === undefined ||
      typeof v === 'boolean' ||
      (typeof v === 'string' && COMPRESSORS.has(v))
    ))
      fail(`.${k} is ${JSON.stringify(v)}`);
  }
}

/** Marks a provider as a WebSocket gateway served at `path` (upgrade on GET). */
export function WebSocketGateway(path: string, options: GatewayOptions = {}) {
  const max = options.maxPayloadLength;
  if (max !== undefined && !(Number.isInteger(max) && max > 0)) {
    throw new Error(
      `@WebSocketGateway('${path}'): maxPayloadLength must be a positive integer (bytes), got ${max}`,
    );
  }
  const limit = options.backpressureLimit;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0 && limit <= 2 ** 32 - 1)) {
    throw new Error(
      `@WebSocketGateway('${path}'): backpressureLimit must be an integer from 0 (no limit) to 2^32-1 bytes, got ${limit}`,
    );
  }
  const closeOnLimit: unknown = options.closeOnBackpressureLimit;
  if (closeOnLimit !== undefined && typeof closeOnLimit !== 'boolean') {
    throw new Error(
      `@WebSocketGateway('${path}'): closeOnBackpressureLimit must be a boolean, got ${JSON.stringify(closeOnLimit)}`,
    );
  }
  checkDeflate(options.perMessageDeflate, path);
  const origin: unknown = options.origin;
  if (Array.isArray(origin)) {
    for (const entry of origin) normalizeAllowedOrigin(entry, path);
  } else if (!(
    origin === undefined ||
    origin === '*' ||
    origin === 'same-origin' ||
    origin === 'same-host' ||
    typeof origin === 'function'
  )) {
    throw new Error(
      `@WebSocketGateway('${path}'): origin must be '*', 'same-host', 'same-origin', a function, or an array of origins like 'https://app.example.com'`,
    );
  }
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[GATEWAY] = { path, options } satisfies GatewayDef;
  };
}

export function getGateway(target: Function): GatewayDef | undefined {
  return readMeta<GatewayDef>(target, GATEWAY);
}
