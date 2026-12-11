import type { CallEnd, Instrumentation, ObservedCall } from '@bunavel/core/internal';
import type { RpcContext } from '../context/rpc.context';
import { messageCarrier } from '../utils/message-headers';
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
