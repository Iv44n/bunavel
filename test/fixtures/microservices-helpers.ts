// Every transport: these helpers serve the tests of all of them.
import 'bunavel/microservices/all';
import { Bunavel, type ModuleImport } from 'bunavel';
import {
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
  type ServerLogger,
  Transport,
} from 'bunavel/microservices';

/** Captures a microservice's logs instead of printing them. */
export function captureLogs() {
  const errors: Array<{ message: string; error: unknown }> = [];
  const warnings: string[] = [];
  const logger: ServerLogger = {
    error: (message, error) => errors.push({ message, error }),
    warn: (message) => warnings.push(message),
  };

  return { logger, errors, warnings };
}

const opened: Array<{ close(): Promise<void> }> = [];

/** A started TCP microservice on a free port, closed by closeAll(). */
export async function startTcp(
  root: ModuleImport,
  setup?: (app: MicroserviceApplication) => void,
  port = 0,
  drainTimeout?: number,
): Promise<{ app: MicroserviceApplication; port: number; logs: ReturnType<typeof captureLogs> }> {
  const app = await Bunavel.createMicroservice(root, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port },
    drainTimeout,
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  setup?.(app);
  opened.push(app);
  await app.listen();

  return { app, port: app.port!, logs };
}

/** A started in-process microservice on `bus` (unique per call by default), closed by closeAll(). */
export async function startInProcess(
  root: ModuleImport,
  setup?: (app: MicroserviceApplication) => void,
  bus: string = `bus-${crypto.randomUUID()}`,
  drainTimeout?: number,
): Promise<{ app: MicroserviceApplication; bus: string; logs: ReturnType<typeof captureLogs> }> {
  const app = await Bunavel.createMicroservice(root, {
    transport: Transport.IN_PROCESS,
    options: { name: bus },
    drainTimeout,
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  setup?.(app);
  opened.push(app);
  await app.listen();

  return { app, bus, logs };
}

export function inProcessClient(bus: string, timeout?: number): ClientProxy {
  const client = createClient({ transport: Transport.IN_PROCESS, options: { name: bus }, timeout });

  opened.push(client);

  return client;
}

export function tcpClient(port: number, timeout?: number): ClientProxy {
  const client = createClient({
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port },
    timeout,
  });

  opened.push(client);

  return client;
}

export async function closeAll(): Promise<void> {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
}

/** Poll until `fn` is true, or fail after `ms`. */
export async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(5);
  }
}

/** A raw TCP connection that collects decoded frames, for wire-level tests. */
export async function rawConnection(port: number) {
  const frames: unknown[] = [];
  let buffer = '';
  let closed = false;
  const decoder = new TextDecoder();
  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port,
    socket: {
      data(_s, chunk) {
        buffer += decoder.decode(chunk, { stream: true });

        for (;;) {
          const hash = buffer.indexOf('#');

          if (hash === -1) return;

          const length = Number(buffer.slice(0, hash));

          if (buffer.length - hash - 1 < length) return;

          frames.push(JSON.parse(buffer.slice(hash + 1, hash + 1 + length)));
          buffer = buffer.slice(hash + 1 + length);
        }
      },
      close() {
        closed = true;
      },
    },
  });

  return {
    socket,
    frames,
    get closed() {
      return closed;
    },
    write(data: string | Uint8Array) {
      socket.write(data);
    },
    end() {
      socket.end();
    },
  };
}
