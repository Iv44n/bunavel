/** The `Life` service of fixtures/grpc/life.proto, for the gRPC lifecycle and client tests. */
import type { Metadata } from '@grpc/grpc-js';
import { Controller, Module } from 'bunavel';
import {
  GrpcContext,
  GrpcMethod,
  GrpcStreamCall,
  GrpcStreamMethod,
  RpcException,
  type GrpcServerCall,
  type GrpcTransportOptions,
  type ReplyStream,
} from 'bunavel/microservices';
import { grpcClient, lifeProto, startGrpc } from './grpc-helpers';

export interface Msg {
  id?: number;
  name?: string;
  data?: Buffer;
}
type Call = (input?: unknown, metadata?: Metadata, options?: object) => ReplyStream<Msg>;
export type Life = Record<
  'slow' | 'echo' | 'wait' | 'hold' | 'flood' | 'midErr' | 'nullItem' | 'up' | 'lag' | 'rawUp',
  Call
>;

export const state = {
  waitAborted: false,
  holdDone: 0,
  produced: 0,
  floodClosed: 0,
  upCancelled: undefined as boolean | undefined,
  lagRead: 0,
};

@Controller()
class LifeService {
  @GrpcMethod('Life')
  async slow(m: Msg) {
    await Bun.sleep(m.id ?? 0);

    return { id: m.id };
  }
  @GrpcMethod('Life')
  echo(m: Msg) {
    return m;
  }
  @GrpcMethod('Life')
  async *wait(m: Msg, ctx: GrpcContext) {
    yield { id: 1 };
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, m.id);

      ctx.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    state.waitAborted = ctx.signal.aborted;
  }
  @GrpcMethod('Life')
  async *hold(m: Msg) {
    yield { id: 1 };
    // Ignores the signal: the server must stop waiting for it all the same.
    await Bun.sleep(m.id ?? 0);
    state.holdDone++;
  }
  @GrpcMethod('Life')
  async *flood(m: Msg) {
    const data = Buffer.alloc(1024, 1);

    try {
      for (let i = 0; i < (m.id ?? 0); i++) {
        state.produced++;
        yield { id: i, data };
      }
    } finally {
      state.floodClosed++;
    }
  }
  @GrpcMethod('Life')
  async *midErr(m: Msg) {
    yield { id: 1 };
    yield { id: 2 };

    if (m.id === 1) throw new RpcException({ code: 5, message: 'mid' });

    throw new Error('boom');
  }
  @GrpcMethod('Life')
  async *nullItem() {
    yield { id: 1 };
    yield null;
    yield { id: 3 };
  }
  @GrpcStreamMethod('Life')
  async up(requests: AsyncIterable<Msg>, ctx: GrpcContext) {
    let n = 0;

    for await (const _ of requests) n++;

    state.upCancelled = ctx.cancelled;

    return { id: n };
  }
  @GrpcStreamMethod('Life')
  async lag(requests: AsyncIterable<Msg>) {
    for await (const _ of requests) {
      state.lagRead++;

      if (state.lagRead === 10) await Bun.sleep(300);

      if (state.lagRead === 11) break;
    }

    return { id: state.lagRead };
  }
  @GrpcStreamCall('Life')
  rawUp(call: GrpcServerCall, ctx: GrpcContext) {
    let n = 0;

    call.on('data', () => n++);
    call.on('end', () => {
      ctx.getCallback()!(null, { id: n });
      // Answered already: a second answer is dropped.
      ctx.getCallback()!(null, { id: -1 });
    });
  }
}
@Module({ controllers: [LifeService] })
export class LifeModule {}

export const lifeOptions = (extra: Partial<GrpcTransportOptions> = {}): GrpcTransportOptions => ({
  package: 'life',
  protoPath: lifeProto,
  ...extra,
});
export const startLife = (drainTimeout?: number) =>
  startGrpc(LifeModule, lifeOptions(), drainTimeout);

export const lifeClient = (url: string, timeout?: number) => {
  const client = grpcClient(lifeOptions({ url }), timeout);

  return { client, life: client.getService<Life>('Life') };
};
