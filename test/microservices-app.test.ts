import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  InjectionToken,
  Module,
  inject,
  type Application,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import {
  ClientProxy,
  ClientsModule,
  MessagePattern,
  RpcContext,
  RpcException,
  Transport,
  createClient,
  injectClient,
  type ClientTransport,
} from 'bunavel/microservices';
import { Test } from 'bunavel/testing';
import { listenLocal } from './fixtures/listen';
import { closeAll, startTcp, tcpClient, until } from './fixtures/microservices-helpers';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();

  await closeAll();
});

@Controller('/users')
class Users {
  @Get('/:id')
  get(ctx: Ctx<'/:id'>) {
    return { id: ctx.params.id };
  }

  @MessagePattern('users.get')
  rpcGet(id: string) {
    return { id, via: 'rpc' };
  }
}

@Module({ controllers: [Users] })
class UsersModule {}

describe('hybrid apps', () => {
  test('one app serves HTTP and a TCP microservice; close() stops both', async () => {
    const app = await Bunavel.create(UsersModule);

    apps.push(app);
    const ms = app.connectMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });

    expect(await app.startAllMicroservices()).toBe(app);
    const server = await listenLocal(app);

    expect(app.getMicroservices()).toEqual([ms]);
    expect(ms.listening).toBe(true);

    const http = await fetch(`http://127.0.0.1:${server.port}/users/7`);

    expect(await http.json()).toEqual({ id: '7' });
    const client = createClient({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: ms.port },
    });

    expect(await client.send('users.get', '9')).toEqual({ id: '9', via: 'rpc' });

    await app.close();
    apps.length = 0;
    expect(ms.listening).toBe(false);
    await expect(client.send('users.get', '9').toPromise()).rejects.toThrow();
    await client.close();
  });

  test('HTTP global guards apply to message handlers only with inheritAppConfig', async () => {
    const seen: string[] = [];

    class Deny implements CanActivate<Context | RpcContext> {
      canActivate(ctx: Context | RpcContext) {
        seen.push(ctx instanceof RpcContext ? 'rpc' : 'http');

        return !(ctx instanceof RpcContext);
      }
    }
    const app = await Bunavel.create(UsersModule);

    apps.push(app);
    app.useGlobalGuards(Deny);
    const plain = app.connectMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });
    const inheriting = app.connectMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      inheritAppConfig: true,
    });

    await app.startAllMicroservices();
    expect(await tcpClient(plain.port!).send('users.get', '1')).toEqual({ id: '1', via: 'rpc' });
    const denied = await tcpClient(inheriting.port!)
      .send('users.get', '1')
      .toPromise()
      .catch((e: unknown) => e);

    expect((denied as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Forbidden resource',
    });
    expect(seen).toEqual(['rpc']);
    expect((await app.handle('/users/2')).status).toBe(200);
    expect(seen).toEqual(['rpc', 'http']);
  });

  test('a testing module can connect a microservice', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [UsersModule] }).compile();

    apps.push(moduleRef);
    const ms = moduleRef.connectMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });

    await moduleRef.startAllMicroservices();
    expect(await tcpClient(ms.port!).send('users.get', 'x')).toEqual({ id: 'x', via: 'rpc' });
  });
});

describe('ClientsModule', () => {
  test('register(): clients injected by name, closed on shutdown', async () => {
    const { port } = await startTcp(UsersModule);
    const TOKEN = new InjectionToken<ClientProxy>('USERS_TOKEN');

    @Injectable()
    class Gateway {
      readonly users = injectClient('USERS_SERVICE');
      readonly byToken = inject(TOKEN);
      readonly byStatic = inject(ClientsModule.token('USERS_SERVICE'));
    }
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'USERS_SERVICE', transport: Transport.TCP, options: { host: '127.0.0.1', port } },
          {
            name: TOKEN,
            transport: Transport.TCP,
            options: { host: '127.0.0.1', port },
            timeout: 500,
          },
        ]),
      ],
      providers: [Gateway],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();
    const gateway = app.get(Gateway);

    expect(gateway.users).toBeInstanceOf(ClientProxy);
    expect(gateway.byStatic).toBe(gateway.users);
    expect(await gateway.users.send('users.get', 'a')).toEqual({ id: 'a', via: 'rpc' });
    expect(await gateway.byToken.send('users.get', 'b')).toEqual({ id: 'b', via: 'rpc' });
    expect(gateway.users.connected).toBe(true);
    await app.close();
    apps.length = 0;
    expect(gateway.users.connected).toBe(false);
  });

  test('registerAsync(): options from a factory with dependencies', async () => {
    const { port } = await startTcp(UsersModule);
    const PORT = new InjectionToken<number>('PORT');

    @Module({ providers: [{ provide: PORT, useValue: port }], exports: [PORT] })
    class ConfigModule {}
    @Module({
      imports: [
        ClientsModule.registerAsync(
          [
            {
              name: 'USERS',
              imports: [ConfigModule],
              inject: [PORT],
              useFactory: (p: number) => ({
                transport: Transport.TCP,
                options: { host: '127.0.0.1', port: p },
              }),
            },
          ],
          { isGlobal: true },
        ),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();
    expect(await app.get(ClientsModule.token('USERS')).send('users.get', 'z')).toEqual({
      id: 'z',
      via: 'rpc',
    });
  });

  test('a custom client transport', async () => {
    const sent: unknown[] = [];
    const transport: ClientTransport = {
      connected: true,
      connect: async () => {},
      close: async () => {},
      cancel: () => {},
      emit: async (p) => void sent.push(p),
      send: (packet, handler) => {
        sent.push(packet);
        queueMicrotask(() =>
          handler.packet({ id: packet.id, response: 'custom', isDisposed: true }),
        );
      },
    };
    const client = createClient({ customClass: () => transport });

    expect(await client.send({ cmd: 'x' }, 1)).toBe('custom');
    await client.emit('e', 2);
    expect(sent).toEqual([
      { pattern: '{"cmd":"x"}', data: 1, id: expect.any(String) },
      { pattern: 'e', data: 2 },
    ]);
  });
});

describe('process shutdown', () => {
  test('SIGTERM drains a handler in flight, then the process exits 0', async () => {
    const child = Bun.spawn(['bun', `${import.meta.dir}/fixtures/microservice-sigterm.ts`], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const reader = child.stdout.getReader();
    let out = '';

    while (!out.includes('\n')) {
      const { value, done } = await reader.read();

      if (done) break;

      out += new TextDecoder().decode(value);
    }

    const port = Number(/READY (\d+)/.exec(out)?.[1]);

    expect(port).toBeGreaterThan(0);
    const client = tcpClient(port);

    expect(await client.send('slow', 1)).toBe('slept 1');
    const pending = client.send('slow', 300).toPromise();

    await Bun.sleep(50);
    child.kill('SIGTERM');
    expect(await pending).toBe('slept 300');
    expect(await child.exited).toBe(0);
    await until(() => !client.connected);
  });
});
