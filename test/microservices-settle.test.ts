/**
 * The dispatcher's `settle` contract, independent of any transport: called exactly once per
 * dispatched packet, after its handlers and replies, with what a transport that acknowledges
 * deliveries needs (handled, internalError, rejected, failed and its error).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';
import { Bunavel, Catch, Controller, Module, UseFilters, UseGuards } from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  RpcException,
  type DispatchResult,
  type MessageDispatcher,
  type MicroserviceApplication,
  type ServerTransport,
  type WritePacket,
} from 'bunavel/microservices';
import { captureLogs } from './fixtures/microservices-helpers';

class Deny {
  canActivate() {
    return false;
  }
}
@Catch()
class Answer {
  catch() {
    return 'filtered';
  }
}

@Controller()
class Handlers {
  @MessagePattern('ok')
  ok() {
    return 1;
  }
  @MessagePattern('throw')
  thr() {
    throw new Error('x');
  }
  @MessagePattern('rpc')
  rpc() {
    throw new RpcException('r');
  }
  @MessagePattern('stream-err')
  async *streamErr() {
    yield 1;
    throw new Error('mid');
  }
  @UseGuards(Deny)
  @MessagePattern('deny')
  deny() {
    return 1;
  }
  @UseGuards(Deny)
  @UseFilters(Answer)
  @MessagePattern('deny-filtered')
  denyFiltered() {
    return 1;
  }
  @MessagePattern('schema', { schema: z.object({ n: z.number() }) })
  schema() {
    return 1;
  }
  @EventPattern('ev')
  e1() {}
  @EventPattern('ev')
  e2() {
    throw new Error('e2');
  }
  @UseGuards(Deny)
  @EventPattern('ev-deny')
  evDeny() {}
}
@Module({ controllers: [Handlers] })
class HandlersModule {}

let dispatcher: MessageDispatcher;
let app: MicroserviceApplication;
const strategy: ServerTransport = {
  name: 'PROBE',
  listen: async (d) => void (dispatcher = d),
  stopAccepting: async () => {},
  close: async () => {},
};

beforeAll(async () => {
  app = await Bunavel.createMicroservice(HandlersModule, { strategy });
  app.logger = captureLogs().logger;
  await app.listen();
});
afterAll(() => app.close());

async function dispatch(packet: object, reply: (p: WritePacket) => unknown = () => {}) {
  const calls: DispatchResult[] = [];
  const replies: WritePacket[] = [];
  let repliesAtSettle = -1;

  dispatcher.dispatch(
    packet,
    () => ({}),
    (p) => {
      replies.push(p);

      return reply(p) as void;
    },
    (result) => {
      calls.push(result);
      repliesAtSettle = replies.length;
    },
  );
  await Bun.sleep(30);

  return { calls, replies, repliesAtSettle };
}

const result = (handled: boolean, internalError = false, rejected = false, failed = false) => ({
  handled,
  internalError,
  rejected,
  failed,
});

/** The result without its `error` (checked on its own). */
const shape = (r: DispatchResult) => {
  const rest = { ...r };

  delete rest.error;

  return rest;
};

describe('dispatch(..., settle)', () => {
  test.each([
    ['ok', { pattern: 'ok', id: '1' }, result(true)],
    ['handler throws', { pattern: 'throw', id: '1' }, result(true, true, false, true)],
    ['RpcException', { pattern: 'rpc', id: '1' }, result(true, false, false, true)],
    ['stream fails midway', { pattern: 'stream-err', id: '1' }, result(true, true, false, true)],
    ['guard denies', { pattern: 'deny', id: '1' }, result(true, false, true, true)],
    [
      'guard denies, a filter answers',
      { pattern: 'deny-filtered', id: '1' },
      result(true, false, true),
    ],
    [
      'schema fails',
      { pattern: 'schema', data: { n: 'x' }, id: '1' },
      result(true, false, true, true),
    ],
    ['no message handler', { pattern: 'nope', id: '1' }, result(false)],
    ['no pattern', { data: 1 }, result(false)],
    ['invalid id', { pattern: 'ok', id: {} }, result(false)],
    ['events: one of two fails', { pattern: 'ev' }, result(true, true, false, true)],
    ['event: guard denies', { pattern: 'ev-deny' }, result(true, false, true, true)],
    ['no event handler', { pattern: 'nope' }, result(false)],
  ])('%s', async (_name, packet, expected) => {
    const { calls, replies, repliesAtSettle } = await dispatch(packet);

    expect(calls.map(shape)).toEqual([expected]);
    // Settled after the last reply was written.
    expect(repliesAtSettle).toBe(replies.length);
  });

  test('a reply that fails to write still reports the internal error', async () => {
    const { calls } = await dispatch({ pattern: 'throw', id: '1' }, () =>
      Promise.reject(new Error('write failed')),
    );

    expect(calls.map(shape)).toEqual([result(true, true, false, true)]);
  });

  test('a failure carries the error as thrown, before serialization', async () => {
    const thrown = (await dispatch({ pattern: 'throw', id: '1' })).calls[0]!;

    expect(thrown.error).toBeInstanceOf(Error);
    expect((thrown.error as Error).message).toBe('x');
    const rpc = (await dispatch({ pattern: 'rpc', id: '1' })).calls[0]!;

    expect(rpc.error).toBeInstanceOf(RpcException);
    const midway = (await dispatch({ pattern: 'stream-err', id: '1' })).calls[0]!;

    expect((midway.error as Error).message).toBe('mid');
    const event = (await dispatch({ pattern: 'ev' })).calls[0]!;

    expect((event.error as Error).message).toBe('e2');
    expect('error' in (await dispatch({ pattern: 'ok', id: '1' })).calls[0]!).toBe(false);
  });
});

@Catch()
class Rethrow {
  catch(error: unknown): never {
    throw error;
  }
}
@Controller()
class Fragile {
  @MessagePattern('throw')
  thr() {
    throw new Error('x');
  }
  @EventPattern('ev-throw')
  evThrow() {
    throw new Error('e');
  }
  @UseFilters(Rethrow)
  @MessagePattern('sneaky')
  sneaky() {
    // Choosing a filter reads `constructor`, which throws.
    throw {
      get constructor(): never {
        throw new Error('constructor getter');
      },
    };
  }
}
const inspectThrows = () =>
  new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error('getPrototypeOf trap');
      },
    },
  );

@Controller()
class Uninspectable {
  @MessagePattern('proxy')
  proxy() {
    throw inspectThrows();
  }
  @EventPattern('ev-proxy')
  evProxy() {
    throw inspectThrows();
  }
}
@Module({ controllers: [Fragile, Uninspectable] })
class FragileModule {}

describe('settle when error reporting itself throws', () => {
  let fragile: MicroserviceApplication;
  let probe: MessageDispatcher;

  beforeAll(async () => {
    fragile = await Bunavel.createMicroservice(FragileModule, {
      strategy: { ...strategy, listen: async (d) => void (probe = d) },
    });
    fragile.logger = captureLogs().logger;

    fragile.onUnhandledError = () => {
      throw new Error('error reporter down');
    };

    await fragile.listen();
  });
  afterAll(() => fragile.close());

  test.each([
    ['handler throws', { pattern: 'throw', id: '1' }, true],
    ['event handler throws', { pattern: 'ev-throw' }, false],
    ['filter selection throws', { pattern: 'sneaky', id: '1' }, true],
    ['inspecting the error throws', { pattern: 'proxy', id: '1' }, true],
    ['inspecting an event’s error throws', { pattern: 'ev-proxy' }, false],
  ])('%s: settled once, as an internal error', async (_name, packet, replies) => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const calls: DispatchResult[] = [];
    const sent: WritePacket[] = [];

    probe.dispatch(
      packet,
      () => ({}),
      (p) => void sent.push(p),
      (r) => void calls.push(r),
    );
    await Bun.sleep(30);
    // What the throwing onUnhandledError couldn't report goes to the console, with its own error.
    const logged = consoleError.mock.calls.map((args) => args.map(String).join(' '));

    consoleError.mockRestore();
    expect(logged.length).toBeGreaterThan(0);

    for (const line of logged) expect(line).toContain('error reporter down');

    // Failed too, with the error it ended with.
    expect(calls.map(shape)).toEqual([result(true, true, false, true)]);
    expect(calls[0]!.error).toBeDefined();
    expect(sent).toEqual(
      replies
        ? [
            {
              err: { status: 'error', message: 'Internal server error' },
              isDisposed: true,
              id: '1',
            },
          ]
        : [],
    );
  });
});
