import type { Carrier } from '@bunavel/core/internal';

/** A header value as text: strings, numbers, booleans, bytes; the first of a list. */
function text(value: unknown): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;

  if (typeof first === 'string') return first;

  if (typeof first === 'number' || typeof first === 'boolean' || typeof first === 'bigint')
    return String(first);

  if (first instanceof Uint8Array) return Buffer.from(first).toString();

  return undefined;
}

/** `key` in a plain record, its case ignored (an exact match first). */
function pick(record: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!record) return undefined;

  const exact = text(record[key]);

  if (exact !== undefined) return exact;

  const lower = key.toLowerCase();

  for (const k of Object.keys(record)) if (k.toLowerCase() === lower) return text(record[k]);

  return undefined;
}

/** `key` in a headers object with get() (NATS' MsgHdrs, gRPC Metadata), its case ignored. */
function pickFrom(headers: unknown, key: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;

  const h = headers as { get?(k: string): unknown; keys?(): Iterable<string> };

  if (typeof h.get !== 'function') return pick(headers as Record<string, unknown>, key);

  const direct = text(h.get(key));

  if (direct) return direct;

  if (typeof h.keys !== 'function') return undefined;

  const lower = key.toLowerCase();

  for (const k of h.keys()) if (k.toLowerCase() === lower) return text(h.get(k)) || undefined;

  return undefined;
}

/** A header from a transport's native headers: NATS headers, AMQP and MQTT 5 properties, Kafka headers, gRPC metadata. */
function nativeHeader(transport: object, key: string): string | undefined {
  const t = transport as {
    getHeaders?(): unknown;
    getMetadata?(): unknown;
    getMessage?(): { headers?: Record<string, unknown> } | undefined;
  };

  try {
    if (typeof t.getHeaders === 'function') return pickFrom(t.getHeaders(), key);

    if (typeof t.getMetadata === 'function') return pickFrom(t.getMetadata(), key);

    if (typeof t.getMessage === 'function') return pick(t.getMessage()?.headers, key);
  } catch {}

  return undefined;
}

const own = (headers: unknown) =>
  typeof headers === 'object' && headers !== null
    ? (headers as Record<string, unknown>)
    : undefined;

/**
 * Where a message's incoming context is read: the packet's `headers` field (what bunavel
 * clients send on transports that carry the packet whole), else the transport's native
 * headers (Kafka, NATS, AMQP, MQTT 5, gRPC metadata), read only when asked.
 */
export function messageCarrier(headers: unknown, transport: object): Carrier {
  const fields = own(headers);

  return { get: (key) => pick(fields, key) ?? nativeHeader(transport, key) };
}

/**
 * A message header for application code (RpcContext.header()): the transport's own first, so
 * a sender can't mask what a broker or proxy set, then the packet's; case ignored.
 */
export function messageHeader(
  headers: unknown,
  transport: object,
  key: string,
): string | undefined {
  return nativeHeader(transport, key) ?? pick(own(headers), key);
}
