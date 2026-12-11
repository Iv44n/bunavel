import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Controller, Module, type Application } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  RpcException,
  Transport,
} from 'bunavel/microservices';
import { Outbox, OutboxModule, OutboxRelay, microservicePublisher } from 'bunavel/outbox';
import { closeAll, startTcp, until } from './fixtures/microservices-helpers';

const apps: Application[] = [];
const sqls: SQL[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();

  for (const sql of sqls.splice(0)) await sql.close();

  await closeAll();
});

const received: unknown[] = [];
let failNext = false;

@Controller()
class Orders {
  @EventPattern('order.placed')
  placed(data: unknown) {
    received.push(['event', data]);
  }
  @MessagePattern({ cmd: 'charge' })
  charge(data: unknown) {
    if (failNext) {
      failNext = false;
      throw new RpcException('card declined');
    }

    received.push(['charge', data]);

    return 'ok';
  }
}
@Module({ controllers: [Orders] })
class OrdersModule {}

const quiet = { debug() {}, warn() {}, error() {} };

describe('microserviceCheck', () => {
  test('up when the service accepts a connection, down when it does not', async () => {
    const { port } = await startTcp(OrdersModule);

    @Module({
      imports: [
        ClientsModule.register([
          { name: 'ORDERS', transport: Transport.TCP, options: { host: '127.0.0.1', port } },
        ]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();
    const health = app.get(HealthCheckService);
    const result = await health.check([
      microserviceCheck({ client: 'ORDERS' }),
      microserviceCheck({ transport: Transport.TCP, options: { host: '127.0.0.1', port } }),
      microserviceCheck({
        name: 'gone',
        transport: Transport.TCP,
        options: { host: '127.0.0.1', port: 1 },
      }),
    ]);

    expect(result.status).toBe('error');
    expect(Object.keys(result.info ?? {}).sort()).toEqual(['microservice', 'microservice:ORDERS']);
    expect(Object.keys(result.error ?? {})).toEqual(['gone']);
  });

  test('down when Redis is unreachable, by client name or inline', async () => {
    const dead = { url: 'redis://127.0.0.1:1', connectionTimeout: 300, autoReconnect: false };

    @Module({
      imports: [
        ClientsModule.register([{ name: 'DEAD', transport: Transport.REDIS, options: dead }]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();
    const result = await app
      .get(HealthCheckService)
      .check([
        microserviceCheck({ client: 'DEAD' }),
        microserviceCheck({ name: 'inline', transport: Transport.REDIS, options: dead }),
      ]);

    expect(result.status).toBe('error');
    expect(Object.keys(result.error ?? {}).sort()).toEqual(['inline', 'microservice:DEAD']);
  });

  test('needs a client or a transport', () => {
    expect(() => microserviceCheck({})).toThrow('pass `client`');
  });
});

describe('microservicePublisher', () => {
  async function boot(port: number, publisher: ReturnType<typeof microservicePublisher>) {
    const sql = new SQL(':memory:');

    sqls.push(sql);
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'ORDERS', transport: Transport.TCP, options: { host: '127.0.0.1', port } },
        ]),
        OutboxModule.forRoot({
          sql,
          logger: quiet,
          relay: { enabled: false },
          publishers: { orders: publisher },
          retry: { backoff: { delay: 1, jitter: 'none' } },
        }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();

    return app;
  }

  test('emit: the topic is the event pattern, the payload its data', async () => {
    received.length = 0;
    const { port } = await startTcp(OrdersModule);
    const app = await boot(port, microservicePublisher({ client: 'ORDERS' }));
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'order.placed', payload: { id: 1 } }));
    expect((await app.get(OutboxRelay).runOnce()).published).toBe(1);
    await until(() => received.length === 1);
    expect(received).toEqual([['event', { id: 1 }]]);
  });

  test('send: a failed handler retries the message', async () => {
    received.length = 0;
    failNext = true;
    const { port } = await startTcp(OrdersModule);
    const app = await boot(
      port,
      microservicePublisher({
        client: 'ORDERS',
        mode: 'send',
        pattern: () => ({ cmd: 'charge' }),
        data: (m) => ({ id: m.id, ...(m.payload as object) }),
      }),
    );
    const outbox = app.get(Outbox);
    const [id] = await outbox.transaction((tx) =>
      outbox.add(tx, { topic: 'order.charge', payload: { cents: 500 } }),
    );
    const relay = app.get(OutboxRelay);

    expect((await relay.runOnce()).retried).toBe(1);
    await Bun.sleep(5);
    expect((await relay.runOnce()).published).toBe(1);
    expect(received).toEqual([['charge', { id, cents: 500 }]]);
  });

  test('an unknown client is a clear error when the relay starts', async () => {
    const app = await boot(1, microservicePublisher({ client: 'NOPE' }));

    await expect(app.get(OutboxRelay).runOnce()).rejects.toThrow(
      'ClientsModule client "NOPE" is not registered',
    );
  });
});
