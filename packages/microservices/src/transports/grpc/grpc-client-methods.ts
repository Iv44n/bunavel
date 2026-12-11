import type { Instrumentation, ObservedCall } from '@bunavel/core/internal';
import { endingSink } from '../../client/observe-client';
import { ReplyStream, type ReplySink } from '../../client/reply-stream';
import { RpcConnectionError } from '../../exceptions/client.errors';
import type { GrpcMethodDefinition, GrpcMetadata, GrpcServiceClient } from './grpc-package';
import { fromServiceError } from './grpc-status';

/** Responses of a stream held for a reader that hasn't taken them, beyond which reading pauses. */
const HIGH_WATER = 64;

/** Per-call options of grpc-js (`deadline`, `credentials`...). */
export interface GrpcCallOptions {
  deadline?: Date | number;
  [option: string]: unknown;
}

/** A grpc-js client call: what the transport uses of it. */
interface ClientCall {
  cancel(): void;
  on(event: string, listener: (...args: never[]) => void): unknown;
  once(event: string, listener: () => void): unknown;
  off(event: string, listener: () => void): unknown;
  write?(value: unknown): boolean;
  end?(): void;
  pause?(): unknown;
  resume?(): unknown;
}

type Requests = AsyncIterable<unknown> | Iterable<unknown>;
type Invoke = (...args: unknown[]) => ClientCall;

/** What a service method needs of the client it belongs to. */
export interface MethodHost {
  /** The grpc-js client of the service; throws RpcConnectionError once closed. */
  client(): GrpcServiceClient;
  /** ms each call may take, unless it passes a deadline; undefined: none. */
  readonly deadline: number | undefined;
  /** The service's name, for the call's span. */
  readonly service?: string;
  /** The app's observability hooks: each call is observed and sends its context. */
  readonly instrumentation?: () => Instrumentation | undefined;
  /** A new, empty grpc-js Metadata. */
  readonly metadata?: () => GrpcMetadata;
}

/**
 * Begins a client call for a gRPC method when the app has observers: the call, and the
 * metadata to send with `traceparent`, `tracestate` and the request id added (a copy of the
 * caller's own, which is left as it was).
 */
function beginGrpcCall(
  host: MethodHost,
  key: string,
  metadata: GrpcMetadata | undefined,
): { call: ObservedCall; metadata: GrpcMetadata } | undefined {
  const instrumentation = host.instrumentation?.();

  if (!instrumentation?.active || !host.metadata) return undefined;

  const service = host.service ?? '';
  const call = instrumentation.begin({
    kind: 'client',
    op: 'rpc',
    name: `${service}/${key}`,
    attributes: { 'rpc.system': 'grpc', 'rpc.service': service, 'rpc.method': key },
  });

  if (!call) return undefined;

  const md = metadata ? metadata.clone() : host.metadata();

  instrumentation.inject((k, v) => md.set(k, v), call);

  return { call, metadata: md };
}

/** grpc-js reads a nil argument as the next one: only what was given is passed. */
const given = (...args: unknown[]) => args.filter((a) => a !== undefined && a !== null);

/** Writes the requests to the call, waiting while it can't take more, then ends it. */
async function pump(call: ClientCall, requests: Requests, aborted: () => boolean): Promise<void> {
  for await (const request of requests as AsyncIterable<unknown>) {
    if (aborted()) return;

    if (!call.write!(request))
      await new Promise<void>((resolve) => {
        const done = () => {
          call.off('drain', done);
          call.off('status', done);
          resolve();
        };

        call.once('drain', done);
        call.once('status', done);
      });
  }

  if (!aborted()) call.end!();
}

/** Feeds a streamed response to the reader, pausing the call while the reader lags behind. */
function readResponses(call: ClientCall, sink: ReplySink<unknown>, done: () => boolean): void {
  let paused = false;

  sink.onRead?.(() => {
    if (paused && (sink.buffered?.() ?? 0) <= HIGH_WATER / 2) {
      paused = false;
      call.resume?.();
    }
  });
  call.on('data', (value: never) => {
    if (done()) return;

    sink.next(value);

    if (!paused && (sink.buffered?.() ?? 0) >= HIGH_WATER) {
      paused = true;
      call.pause?.();
    }
  });
}

/**
 * One method of `getService()`: a unary or client-streaming method returns a ReplyStream
 * that resolves to the response; a server-streaming or bidirectional one a ReplyStream to
 * iterate. A request-streaming method takes the requests as an (async) iterable. Errors
 * reject with an RpcException holding `{ code, message }`.
 */
export function clientMethod(
  host: MethodHost,
  key: string,
  method: GrpcMethodDefinition,
): (input?: unknown, metadata?: GrpcMetadata, options?: GrpcCallOptions) => ReplyStream<unknown> {
  return (input, callerMetadata, options) =>
    new ReplyStream<unknown>((reader: ReplySink<unknown>) => {
      const observed = beginGrpcCall(host, key, callerMetadata);
      const sink = observed ? endingSink(reader, observed.call) : reader;
      const metadata = observed ? observed.metadata : callerMetadata;
      let done = false;

      const fail = (error: unknown) => {
        if (done) return;

        done = true;
        sink.error(isGrpcError(error) ? fromServiceError(error) : error);
      };

      let client: GrpcServiceClient;

      try {
        client = host.client();
      } catch (error) {
        fail(error);

        return () => {};
      }

      const invoke = (client[key] as Invoke).bind(client);
      const opts =
        options?.deadline === undefined && host.deadline !== undefined
          ? { ...options, deadline: Date.now() + host.deadline }
          : options;

      const callback = (error: unknown, response: unknown) => {
        if (error) return fail(error);

        if (done) return;

        done = true;
        sink.next(response);
        sink.complete();
      };

      // A request left out is the empty message, so the metadata stays in its own place.
      const head = method.requestStream ? [] : [input ?? {}];
      const call = method.responseStream
        ? invoke(...head, ...given(metadata, opts))
        : invoke(...head, ...given(metadata, opts), callback);

      if (method.responseStream) {
        readResponses(call, sink, () => done);
        call.on('error', (error: never) => fail(error));
        call.on('end', () => {
          if (done) return;

          done = true;
          sink.complete();
        });
      }

      if (method.requestStream)
        pump(call, input as Requests, () => done).catch((error: unknown) => {
          fail(error);
          call.cancel();
        });

      return () => {
        if (done) return;

        done = true;
        call.cancel();

        // The consumer stopped early: not a failure.
        if (observed) {
          observed.call.setAttribute('bunavel.reply.abandoned', true);
          observed.call.end();
        }
      };
    });
}

const isGrpcError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  typeof (error as { code?: unknown }).code === 'number' &&
  'metadata' in error;

export const clientClosed = () => new RpcConnectionError('Client closed');
