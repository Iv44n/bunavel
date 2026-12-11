// Lifecycle chaos, over every transport where it applies: closing while busy or twice at
// once, a handler closing its own client, drainTimeout 0, calls before the server is up, and
// (TCP) a server killed with SIGKILL mid-request, then restarted on the same port.
//
// The transport matrix is TCP, in-process and Redis. Over NATS and RabbitMQ the same cases
// hold with other expected values (a request to a server that is gone or not up yet times
// out on NATS and waits in the queue on RabbitMQ, instead of failing fast), and their
// outages need a broker of their own to restart: their own suites cover those.
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Bunavel, Controller, Get, Injectable, Module } from 'bunavel';
import { createClient, MessagePattern, Transport, type ClientProxy } from 'bunavel/microservices';
import {
  clientOptions,
  closeEdge,
  freePort,
  inBatches,
  gate,
  outcome,
  p,
  startOver,
  track,
  CORE_TRANSPORTS,
  waitFor,
} from './fixtures/microservices-edge';
import { listenLocal } from './fixtures/listen';
import { captureLogs, rawConnection } from './fixtures/microservices-helpers';

afterEach(closeEdge);

let hold = gate();
let started = 0;
let own: ClientProxy | undefined;

@Controller()
class Life {
  @MessagePattern(p('echo'))
  echo(data: unknown) {
    return data;
  }
  @MessagePattern(p('held'))
  async held(data: unknown) {
    started++;
    await hold.promise;

    return data;
  }
  @MessagePattern(p('close-own-client'))
  async closeOwnClient() {
    await own!.close();

    return 'closed my caller';
  }
}
let shutdowns = 0;

@Injectable()
class ShutdownProbe {
  onApplicationShutdown() {
    shutdowns++;
  }
}
@Module({ controllers: [Life], providers: [ShutdownProbe] })
class LifeModule {}

describe.each(CORE_TRANSPORTS)('%s', (transport) => {
  test('close() twice at once, on the server and on a client, settles both, once', async () => {
    const { app, client } = await startOver(transport, LifeModule);
    const c = client(2000);

    expect(await c.send(p('echo'), 1)).toBe(1);
    await Promise.all([c.close(), c.close()]);
    shutdowns = 0;
    await Promise.all([app.close(), app.close()]);
    await app.close();
    // Shut down once, however many close() calls overlapped or followed.
    expect(shutdowns).toBe(1);
  });

  test('a request issued while close() runs settles, and the client works again afterwards', async () => {
    const { client } = await startOver(transport, LifeModule);
    const c = client(2000);

    expect(await c.send(p('echo'), 'warm')).toBe('warm');
    const closing = c.close();
    const during = outcome(() => c.send(p('echo'), 'during').toPromise());

    await closing;
    // Over TCP it rides the closing connection and fails; in-process and over Redis close()
    // has already let go, so it opens a new one. Either way it settles.
    expect([
      JSON.stringify({ ok: 'during' }),
      JSON.stringify({ error: 'RpcConnectionError', message: 'Client closed' }),
    ]).toContain(JSON.stringify(await during));
    expect(await c.send(p('echo'), 'again')).toBe('again');
  });

  test('a handler that closes its own caller’s client: the call fails, the client recovers', async () => {
    const { client } = await startOver(transport, LifeModule);

    own = client(2000);
    expect(await outcome(() => own!.send(p('close-own-client'), null))).toEqual({
      error: 'RpcConnectionError',
      message: 'Client closed',
    });
    expect(await own.send(p('echo'), 'back')).toBe('back');
  });

  test('drainTimeout 0: close() doesn’t wait, and the request in flight fails', async () => {
    const { app, client } = await startOver(transport, LifeModule, { drainTimeout: 0 });
    const c = client(500);

    hold = gate();
    started = 0;
    const inFlight = outcome(() => c.send(p('held'), 1));

    await waitFor(() => started === 1);
    await app.close();
    hold.open();
    // Over Redis nothing tells the client: its reply never comes, so it times out.
    expect(await inFlight).toEqual(
      transport === 'REDIS'
        ? { error: 'RpcTimeoutError', message: `No reply to "${p('held')}" within 500ms` }
        : { error: 'RpcConnectionError', message: 'Connection closed' },
    );
  });

  test('a burst of calls before the server listens fails fast (or times out over Redis); then it works', async () => {
    const port = freePort();
    const bus = `edge-early-${crypto.randomUUID()}`;
    const c = track(createClient({ ...clientOptions(transport, { port, bus }), timeout: 300 }));
    const early = await Promise.all(
      Array.from({ length: 200 }, (_, i) => outcome(() => c.send(p('echo'), i))),
    );
    const kinds = new Set(early.map((o) => (o as { error?: string }).error));

    expect([...kinds]).toEqual([transport === 'REDIS' ? 'RpcTimeoutError' : 'RpcConnectionError']);
    const app = await Bunavel.createMicroservice(
      LifeModule,
      transport === 'TCP'
        ? { transport: Transport.TCP, options: { host: '127.0.0.1', port } }
        : transport === 'REDIS'
          ? { transport: Transport.REDIS, options: clientOptions('REDIS', {}).options }
          : { transport: Transport.IN_PROCESS, options: { name: bus } },
    );

    app.logger = captureLogs().logger;
    track(app);
    await app.listen();
    expect(await c.send(p('echo'), 'now')).toBe('now');
  });
});

describe('TCP server process', () => {
  const fixture = join(import.meta.dir, 'fixtures', 'microservices-edge-server.ts');

  /** Spawn the fixture server; resolves once it printed `READY <port>`. */
  async function spawnServer(port = 0) {
    const child = Bun.spawn([process.execPath, fixture], {
      env: { ...process.env, PORT: String(port) },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    track({ close: async () => void child.kill('SIGKILL') });
    const reader = child.stdout.getReader();
    let out = '';

    const lines = async (until: (text: string) => boolean) => {
      while (!until(out)) {
        const { value, done } = await reader.read();

        if (done) throw new Error(`server exited: ${out}`);

        out += new TextDecoder().decode(value);
      }
    };

    await lines((text) => /READY \d+/.test(text));

    return { child, port: Number(/READY (\d+)/.exec(out)![1]), lines };
  }

  test('killed with SIGKILL mid-request: a clear RpcConnectionError, then recovery on restart', async () => {
    const first = await spawnServer();
    const client = track(
      createClient({ ...clientOptions('TCP', { port: first.port }), timeout: 5000 }),
    );

    expect(await client.send('echo', 'up')).toBe('up');
    const inFlight = outcome(() => client.send('slow', 10_000));

    await first.lines((text) => text.includes('STARTED'));
    first.child.kill('SIGKILL');
    expect(await inFlight).toEqual({ error: 'RpcConnectionError', message: 'Connection closed' });
    await first.child.exited;
    // While it is down: refused, fast.
    expect(await outcome(() => client.send('echo', 'down'))).toMatchObject({
      error: 'RpcConnectionError',
    });
    await spawnServer(first.port);
    expect(await client.send('echo', 'back')).toBe('back');
  });

  test('SIGTERM sent twice still drains the handler in flight, then exits 0', async () => {
    const server = await spawnServer();
    const client = track(createClient({ ...clientOptions('TCP', { port: server.port }) }));
    const pending = client.send('slow', 300).toPromise();

    await server.lines((text) => text.includes('STARTED'));
    server.child.kill('SIGTERM');
    server.child.kill('SIGTERM');
    expect(await pending).toBe('slept 300');
    expect(await server.child.exited).toBe(0);
  });
});

@Controller('hybrid')
class HybridHttp {
  @Get('held')
  async held() {
    started++;
    await hold.promise;

    return { http: 'done' };
  }
}
@Module({ controllers: [HybridHttp, Life] })
class HybridModule {}

describe('hybrid app', () => {
  test('closing with an HTTP request and a TCP request in flight lets both finish', async () => {
    const app = await Bunavel.create(HybridModule);

    track(app);
    const ms = app.connectMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });

    ms.logger = captureLogs().logger;
    await app.startAllMicroservices();
    const server = await listenLocal(app);
    const c = track(createClient({ ...clientOptions('TCP', { port: ms.port }), timeout: 3000 }));

    hold = gate();
    started = 0;
    const http = fetch(`http://127.0.0.1:${server.port}/hybrid/held`).then((r) => r.json());
    const rpc = c.send(p('held'), 'rpc').toPromise();

    await waitFor(() => started === 2);
    const closing = app.close();

    await waitFor(() => !ms.listening);
    // Both are draining: a new message is turned away while the two in flight still run.
    expect(await outcome(() => c.send(p('echo'), 'late'))).toEqual({
      rpc: { status: 'error', message: 'The remote service is shutting down' },
    });
    hold.open();
    expect(await Promise.all([http, rpc])).toEqual([{ http: 'done' }, 'rpc']);
    await closing;
    expect(ms.listening).toBe(false);
  });
});

describe('TCP connections', () => {
  test('200 idle connections are all closed by close(), promptly', async () => {
    const { app } = await startOver('TCP', LifeModule);
    const conns = await inBatches(200, () => rawConnection(app.port!));
    const transport = app.transport as unknown as { connections: number };

    await waitFor(() => transport.connections === 200);
    const begun = Date.now();

    await app.close();
    await waitFor(() => conns.every((c) => c.closed), 3000, 'every connection to close');
    expect(Date.now() - begun).toBeLessThan(3000);
    expect(transport.connections).toBe(0);
  });
});

describe('Redis client', () => {
  test('close() while Bun keeps retrying an unreachable Redis returns at once', async () => {
    const client = createClient({
      transport: Transport.REDIS,
      options: { url: `redis://127.0.0.1:${freePort()}` },
      timeout: 200,
    });
    const sent = await outcome(() => client.send(p('echo'), 1));

    expect(sent).toMatchObject({ error: 'RpcTimeoutError' });
    const begun = Date.now();

    await client.close();
    expect(Date.now() - begun).toBeLessThan(1000);
  });
});
