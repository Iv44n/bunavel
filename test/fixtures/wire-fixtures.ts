/**
 * Shared by the wire option suites (test/microservices-wire-*.test.ts): a module whose
 * lifecycle hooks are counted, codecs, and a TCP server and client built from partial options.
 */
import { Bunavel, Controller, Injectable, Module, SHUTDOWN_SIGNAL, inject } from 'bunavel';
import {
  createClient,
  MessagePattern,
  Transport,
  type BinaryCodec,
  type ClientOptions,
  type MicroserviceOptions,
  type TextCodec,
} from 'bunavel/microservices';
import { captureLogs } from './microservices-helpers';

export const opened: Array<{ close(): Promise<void> }> = [];

/** Closes what the test opened: each suite registers it, `afterEach(closeOpened)`. */
export async function closeOpened(): Promise<void> {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
}

export const hooks = { init: 0, beforeShutdown: 0, destroy: 0, shutdown: 0, aborted: false };

@Injectable()
class Lifecycle {
  private readonly signal = inject(SHUTDOWN_SIGNAL);
  onModuleInit() {
    hooks.init++;
  }
  beforeShutdown() {
    hooks.beforeShutdown++;
  }
  onModuleDestroy() {
    hooks.destroy++;
    hooks.aborted = this.signal.aborted;
  }
  onApplicationShutdown() {
    hooks.shutdown++;
  }
}

@Controller()
class Echo {
  @MessagePattern('echo')
  echo(data: unknown) {
    return { echoed: data };
  }
}

@Module({ controllers: [Echo], providers: [Lifecycle] })
export class EchoModule {}

export const codec: TextCodec = {
  name: 'test',
  contentType: 'application/x-test',
  binary: false,
  encode: (value) => JSON.stringify(value),
  decode: (data) => JSON.parse(data),
};

export const binaryCodec: BinaryCodec = {
  name: 'test-bytes',
  contentType: 'application/x-test-bytes',
  binary: true,
  encode: (value) => new TextEncoder().encode(JSON.stringify(value)),
  decode: (data) => JSON.parse(new TextDecoder().decode(data)),
};

/** A codec written as a class with static members. */
export class StaticCodec {
  static readonly contentType = 'application/x-static';
  static readonly binary = false;
  static encode(value: unknown): string {
    return JSON.stringify(value);
  }
  static decode(data: string): unknown {
    return JSON.parse(data);
  }
}

/** A TCP server with these options on top, on a free port. */
export async function server(options: Partial<MicroserviceOptions>) {
  const app = await Bunavel.createMicroservice(EchoModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 0 },
    ...options,
  } as MicroserviceOptions);

  app.logger = captureLogs().logger;
  opened.push(app);

  return app;
}

/** A TCP client with these options on top (it never connects). */
export const client = (options: Partial<ClientOptions>) => {
  const proxy = createClient({
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 1 },
    ...options,
  } as ClientOptions);

  opened.push(proxy);

  return proxy;
};
