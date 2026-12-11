/**
 * How a gRPC handler reads a request stream, without a server: read-ahead, the end of the
 * requests on a half-close or a cancel, and a failing request stream.
 */
import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { GrpcServerCall } from 'bunavel/microservices';
import { requestsOf } from '../packages/microservices/src/transports/grpc/grpc-requests';
import { toGrpcStatus } from '../packages/microservices/src/transports/grpc/grpc-status';

/** A stand-in for grpc-js' server call: an emitter that counts pause() and resume(). */
function fakeCall() {
  const call = new EventEmitter() as EventEmitter & {
    cancelled: boolean;
    paused: number;
    resumed: number;
    pause(): void;
    resume(): void;
  };

  call.cancelled = false;
  call.paused = 0;
  call.resumed = 0;
  call.pause = () => void call.paused++;
  call.resume = () => void call.resumed++;

  return call;
}

const asCall = (call: ReturnType<typeof fakeCall>) => call as unknown as GrpcServerCall;

async function readAll(requests: AsyncIterable<unknown>) {
  const out: unknown[] = [];

  for await (const r of requests) out.push(r);

  return out;
}

describe('gRPC request streams', () => {
  test('reading pauses 16 requests ahead of the handler, and resumes as it catches up', async () => {
    const call = fakeCall();
    const requests = requestsOf(asCall(call));

    for (let i = 0; i < 16; i++) call.emit('data', i);

    expect(call.paused).toBe(1);
    const it = requests[Symbol.asyncIterator]();

    for (let i = 0; i < 8; i++) expect((await it.next()).value).toBe(i);

    expect(call.resumed).toBe(1);
  });

  test('a half-close ends the requests on the next timer, a cancel at once', async () => {
    const call = fakeCall();
    const reading = readAll(requestsOf(asCall(call)));

    call.emit('data', 1);
    call.emit('end');
    // grpc-js marks a cancelled call after its `end`: still within that timer.
    call.cancelled = true;
    expect(await reading).toEqual([1]);
    const cancelled = fakeCall();
    const reading2 = readAll(requestsOf(asCall(cancelled)));

    cancelled.emit('data', 1);
    cancelled.emit('cancelled');
    expect(await reading2).toEqual([1]);
  });

  test('a request stream that fails throws in the handler; one failing on cancel just ends', async () => {
    const call = fakeCall();
    const reading = readAll(requestsOf(asCall(call)));

    call.emit('error', new Error('bad frame'));
    expect(String(await reading.catch((e: unknown) => e))).toContain('bad frame');
    const cancelled = fakeCall();
    const reading2 = readAll(requestsOf(asCall(cancelled)));

    cancelled.cancelled = true;
    cancelled.emit('error', new Error('Cancelled'));
    expect(await reading2).toEqual([]);
  });

  test('the requests of a call can be read once', () => {
    const requests = requestsOf(asCall(fakeCall()));

    requests[Symbol.asyncIterator]();
    expect(() => requests[Symbol.asyncIterator]()).toThrow('once');
  });
});

describe('gRPC status from a reply error', () => {
  test('code, details or message, and text grpc-js can encode', () => {
    expect(toGrpcStatus({ code: 5, message: 'no' })).toEqual({ code: 5, details: 'no' });
    expect(toGrpcStatus({ code: 9, details: 'd', message: 'm' })).toEqual({
      code: 9,
      details: 'd',
    });
    expect(toGrpcStatus('plain')).toEqual({ code: 2, details: 'plain' });
    expect(toGrpcStatus({ code: 1.5, message: 'x' }).code).toBe(2);
    // A lone surrogate can't go in the grpc-message trailer: it becomes U+FFFD.
    expect(toGrpcStatus({ code: 5, message: 'a\ud800b' }).details).toBe('a\ufffdb');
    expect(toGrpcStatus({ code: 5, message: '🚀' }).details).toBe('🚀');
  });
});
