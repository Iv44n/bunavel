import type { CallEnd, Carrier, Instrumentation, ObservedCall } from '@bunavel/core/internal';
import type { RpcContext } from '../context/rpc.context';
import type { Verdict } from './dispatch-verdict';

/** OpenTelemetry's `messaging.system` for each transport. */
const SYSTEM: Record<string, string> = {
  TCP: 'tcp',
  REDIS: 'redis',
  NATS: 'nats',
  RMQ: 'rabbitmq',
  KAFKA: 'kafka',
  MQTT: 'mqtt',
  GRPC: 'grpc',
  IN_PROCESS: 'in_process',
};

/**
 * Begins observing one message (a request or an event) when the app has observers; its
 * headers (see messageCarrier) carry the incoming context.
 */
export function beginMessage(
  instrumentation: Instrumentation | undefined,
  transport: string,
  ctx: RpcContext,
  /** The packet's `headers` field. */
  headers: unknown,
): ObservedCall | undefined {
  if (!instrumentation?.active) return undefined;
  const { pattern: route, id } = ctx;
  const carrier = messageCarrier(headers, ctx.transport as object);
  return instrumentation.begin({
    kind: 'server',
    op: id === undefined ? 'event' : 'rpc',
    // A message starts from its own headers, never from whatever call the listener began in.
    root: true,
    name: route,
    carrier,
    attributes: {
      'messaging.system': SYSTEM[transport] ?? transport.toLowerCase(),
      'messaging.destination.name': route,
      'messaging.operation.type': 'process',
      'messaging.message.id': id === undefined ? undefined : String(id),
    },
  });
}

/** How a handler's verdict ends its call: an internal error fails it, a filtered one is a failed outcome. */
export function messageEnd(verdict: Verdict): CallEnd {
  return verdict.internalError
    ? { error: verdict.error ?? new Error('Internal server error'), failed: true }
    : { failed: verdict.failed };
}

/** A header from a transport's native headers: NATS headers, AMQP and MQTT 5 properties, Kafka headers, gRPC metadata. */
function nativeHeader(transport: object, key: string): string | undefined {
  const t = transport as {
    getHeaders?(): { get?(k: string): string } | undefined;
    getMetadata?(): unknown;
    getMessage?(): { headers?: Record<string, unknown> } | undefined;
  };
  try {
    if (typeof t.getHeaders === 'function') return t.getHeaders()?.get?.(key) || undefined;
    if (typeof t.getMetadata === 'function') {
      const m = t.getMetadata() as
        | { get?(k: string): unknown }
        | Record<string, unknown>
        | undefined;
      if (m && typeof m.get === 'function') {
        const v = (m.get as (k: string) => unknown)(key);
        const first = Array.isArray(v) ? v[0] : v;
        return first === undefined || first === null ? undefined : String(first);
      }
      const v = (m as Record<string, unknown> | undefined)?.[key];
      return typeof v === 'string' ? v : undefined;
    }
    if (typeof t.getMessage === 'function') {
      const v = t.getMessage()?.headers?.[key];
      const first = Array.isArray(v) ? v[0] : v;
      if (typeof first === 'string') return first;
      return first instanceof Uint8Array ? Buffer.from(first).toString() : undefined;
    }
  } catch {}
  return undefined;
}

/**
 * Where a message's incoming context is read: the packet's `headers` field (what bunavel
 * clients send on transports that carry the packet whole), else the transport's native
 * headers (Kafka, NATS, AMQP, MQTT 5, gRPC metadata), read only when asked.
 */
export function messageCarrier(headers: unknown, transport: object): Carrier {
  const own =
    typeof headers === 'object' && headers !== null
      ? (headers as Record<string, unknown>)
      : undefined;
  return {
    get(key) {
      const v = own?.[key];
      return typeof v === 'string' ? v : nativeHeader(transport, key);
    },
  };
}
