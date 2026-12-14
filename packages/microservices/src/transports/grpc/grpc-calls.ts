import { GrpcContext, type GrpcCallback, type GrpcServerCall } from '../../context/grpc.context';
import { GrpcMethodStreamingType } from '../../decorators/grpc.decorators';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { MessageDispatcher, ReplyFn } from '../../interfaces/transport.interface';
import { ReplyClosedError } from '../../server/reply-errors';
import type { GrpcMethodDefinition, GrpcMetadata, GrpcPackage } from './grpc-package';
import { requestsOf } from './grpc-requests';
import { toGrpcStatus } from './grpc-status';

const INTERNAL = 13;
const NO_RESPONSE = {
  code: INTERNAL,
  details: 'The handler completed without emitting a response',
};
/** grpc-js can't serialize a missing message (and a Node stream refuses null). */
const NULL_RESPONSE = { code: INTERNAL, details: 'The handler emitted a null response' };
const isNil = (value: unknown) => value === undefined || value === null;

/** A call that writes responses: a server-streaming or bidirectional one. */
interface WritableCall extends GrpcServerCall {
  write(value: unknown): boolean;
  end(): void;
  emit(event: 'error', status: object): boolean;
  once(event: 'drain' | 'cancelled', listener: () => void): unknown;
  off(event: 'drain' | 'cancelled', listener: () => void): unknown;
}

export interface CallEnv {
  grpc: GrpcPackage;
  dispatcher: MessageDispatcher;
  /** A packet id of its own per call. */
  nextId(): string;
}

/** The error a reply packet carries, as the status grpc-js sends. */
const statusOf = (err: unknown): object => toGrpcStatus(err);

/** Answers a unary or client-streaming call: the first response, or the error. */
function unaryReply(call: GrpcServerCall, callback: GrpcCallback): ReplyFn {
  let answered = false;

  return (out: WritePacket) => {
    if (answered) return;

    if ('err' in out) callback(statusOf(out.err));
    else if ('response' in out) callback(isNil(out.response) ? NULL_RESPONSE : null, out.response);
    else if (out.isDisposed) callback(NO_RESPONSE);
    else return;

    answered = true;
  };
}

/** Writes each response of a streaming call, waiting for the client while it can't take more. */
function streamReply(call: WritableCall): ReplyFn {
  return (out: WritePacket) => {
    // After a cancel grpc-js refuses the write, and the handler's stream is closed.
    if ('err' in out) return void call.emit('error', statusOf(out.err));

    if ('response' in out && isNil(out.response)) {
      call.emit('error', NULL_RESPONSE);
      // Stops the handler's stream: the call is over.
      throw new ReplyClosedError();
    }

    if ('response' in out && !call.write(out.response))
      return new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          call.off('cancelled', onCancel);
          resolve();
        };

        const onCancel = () => {
          call.off('drain', onDrain);
          reject(new ReplyClosedError());
        };

        call.once('drain', onDrain);
        call.once('cancelled', onCancel);
      }).then(() => {
        if (out.isDisposed) call.end();
      });

    if (out.isDisposed) call.end();

    return undefined;
  };
}

/**
 * A `GrpcStreamCall` handler answers the call itself: a client-streaming one through its
 * callback (or with what it returns), a bidirectional one by writing and ending it. Only an
 * error it ends with is answered here.
 */
function passThroughReply(call: WritableCall, callback: GrpcCallback | undefined): ReplyFn {
  return (out: WritePacket) => {
    if (call.cancelled) return;

    if (!callback) {
      if ('err' in out) call.emit('error', statusOf(out.err));

      return;
    }

    if ('err' in out) callback(statusOf(out.err));
    else if ('response' in out && out.response !== undefined) callback(null, out.response);
  };
}

/**
 * grpc-js' implementation of one method, dispatching each call to the handler of `route`
 * (whose `streaming` says how it takes the call).
 */
export function implementMethod(
  env: CallEnv,
  method: GrpcMethodDefinition,
  route: string,
  streaming: GrpcMethodStreamingType,
): (call: GrpcServerCall, callback?: GrpcCallback) => void {
  const makeMetadata = (): GrpcMetadata => new env.grpc.Metadata();

  return (call, callback) => {
    if (call.cancelled) return;

    let answer = callback;

    if (streaming === GrpcMethodStreamingType.PT_STREAMING && callback) {
      // Once: the handler may answer through it, and an error it ends with after that is dropped.
      let answered = false;

      answer = (error, response) => {
        if (answered) return;

        answered = true;
        callback(error, response);
      };
    }

    // Aborted when the client cancels (or its deadline passes): the handler can stop, and the
    // server stops waiting for it.
    const abort = new AbortController();

    call.on('cancelled', () => abort.abort(new Error('The client cancelled the call')));
    const own = streaming === GrpcMethodStreamingType.PT_STREAMING ? answer : undefined;
    const context = () => new GrpcContext(call, method.path, own, makeMetadata, abort.signal);
    let data: unknown;
    let reply: ReplyFn;

    if (streaming === GrpcMethodStreamingType.PT_STREAMING) {
      data = call;
      reply = passThroughReply(call as WritableCall, method.responseStream ? undefined : answer);
    } else {
      data = method.requestStream ? requestsOf(call) : call.request;
      reply = method.responseStream ? streamReply(call as WritableCall) : unaryReply(call, answer!);
    }

    env.dispatcher.dispatch(
      { pattern: route, data, id: env.nextId() },
      context,
      reply,
      undefined,
      abort.signal,
    );
  };
}
