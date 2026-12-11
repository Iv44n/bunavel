import type { Instrumentation, ObservedCall } from '@bunavel/core/internal';
import type { ClientTransport } from '../interfaces/transport.interface';
import type { ReplySink } from './reply-stream';
import { RequestAbandoned } from './start-request';

/** `TcpClientTransport` → `tcp`, as OpenTelemetry's `messaging.system`. */
function systemOf(transport: ClientTransport): string {
  const name = transport.constructor?.name ?? '';
  const base = name.replace(/ClientTransport$|Client$/, '').toLowerCase();

  return base === 'rmq' ? 'rabbitmq' : base === 'inprocess' ? 'in_process' : base || 'unknown';
}

/**
 * Begins a client call for a request (`send`) or an event (`emit`) when the app has
 * observers, with the headers to send: `traceparent`, `tracestate`, the request id.
 */
export function beginClientCall(
  instrumentation: Instrumentation | undefined,
  transport: ClientTransport,
  route: string,
  event: boolean,
): { call: ObservedCall; headers: Record<string, string> } | undefined {
  if (!instrumentation?.active) return undefined;

  const call = instrumentation.begin({
    kind: event ? 'producer' : 'client',
    op: event ? 'event' : 'rpc',
    name: route,
    attributes: {
      'messaging.system': systemOf(transport),
      'messaging.destination.name': route,
      'messaging.operation.type': 'send',
    },
  });

  if (!call) return undefined;

  const headers: Record<string, string> = {};

  instrumentation.inject((k, v) => void (headers[k] = v), call);

  return { call, headers };
}

/** A reply sink that ends `call` when the reply completes or fails. */
export function endingSink<R>(sink: ReplySink<R>, call: ObservedCall): ReplySink<R> {
  return {
    buffered: sink.buffered && (() => sink.buffered!()),
    onRead: sink.onRead && ((fn) => sink.onRead!(fn)),
    next: (value) => sink.next(value),
    error: (error) => {
      // The consumer stopping early (a `for await` left with break) isn't a failure.
      if (error instanceof RequestAbandoned) {
        call.setAttribute('bunavel.reply.abandoned', true);
        call.end();
      } else call.end({ error });

      sink.error(error);
    },
    complete: () => {
      call.end();
      sink.complete();
    },
  };
}
