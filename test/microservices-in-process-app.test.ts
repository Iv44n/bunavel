// The in-process transport inside apps: a hybrid modular monolith, a testing module, the
// health check and the outbox publisher.
import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  UseGuards,
  type Application,
  type CanActivate,
  type Ctx,
} from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  RpcException,
  Transport,
  createClient,
  injectClient,
  type RpcContext,
} from 'bunavel/microservices';
import { Outbox, OutboxModule, OutboxRelay, microservicePublisher } from 'bunavel/outbox';
import { Test, request } from 'bunavel/testing';
import { closeAll, inProcessClient, startInProcess, until } from './fixtures/microservices-helpers';

const apps: Application[] = [];
const sqls: SQL[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();

  for (const sql of sqls.splice(0)) await sql.close();

  await closeAll();
});

const placed: unknown[] = [];

class InternalOnly implements CanActivate<RpcContext> {
  canActivate(ctx: RpcContext) {
    return (ctx.data as { internal?: boolean } | null)?.internal === true;
  }
}

// The orders "service": message handlers only, no idea which transport serves them.
@Controller()
class OrdersHandlers {
  @MessagePattern({ cmd: 'order.total' })
  total(items: number[]) {
    return items.reduce((a, b) => a + b, 0);
  }
  @UseGuards(InternalOnly)
  @MessagePattern('order.audit')
  audit() {
    return 'audited';
  }
  @EventPattern('order.placed')
  onPlaced(order: unknown) {
    placed.push(order);
  }
}
@Module({ controllers: [OrdersHandlers] })
class OrdersModule {}

// The HTTP side, in another module, calls the orders service through a client.
@Controller('/checkout')
class Checkout {
  private readonly orders = injectClient('ORDERS');

  @Get('/:a/:b')
  async total(ctx: Ctx<'/:a/:b'>) {
    const total = await this.orders.send<number>({ cmd: 'order.total' }, [
      Number(ctx.params.a),
      Number(ctx.params.b),
    ]);

    await this.orders.emit('order.placed', { total });

    return { total };
  }
}
@Module({
  imports: [
    ClientsModule.register([
      { name: 'ORDERS', transport: Transport.IN_PROCESS, options: { name: 'orders-monolith' } },
    ]),
  ],
  controllers: [Checkout],
})
class CheckoutModule {}

@Module({ imports: [OrdersModule, CheckoutModule] })
class MonolithModule {}

describe('hybrid modular monolith', () => {
  test('an HTTP module calls a message handler in the same app, without a network', async () => {
    placed.length = 0;
    const app = await Bunavel.create(MonolithModule);

    apps.push(app);
    const ms = app.connectMicroservice({
      transport: Transport.IN_PROCESS,
      options: { name: 'orders-monolith' },
    });

    await app.startAllMicroservices();
    expect(ms.listening).toBe(true);
    await request(app).get('/checkout/2/3').expect(200, { total: 5 });
    await until(() => placed.length === 1);
    expect(placed).toEqual([{ total: 5 }]);
    await app.close();
    expect(ms.listening).toBe(false);
    // The bus is free again once the app closed.
    await expect(inProcessClient('orders-monolith').connect()).rejects.toThrow('No in-process');
  });
});

describe('testing message handlers', () => {
  test('a testing module, with overrides, driven by an in-process client', async () => {
    const app = await Test.createTestingModule({
      imports: [
        OrdersModule,
        ClientsModule.register([
          { name: 'ORDERS', transport: Transport.IN_PROCESS, options: { name: 'orders-test' } },
        ]),
      ],
    })
      .overrideGuard(InternalOnly)
      .useValue({ canActivate: () => true })
      .compile();

    apps.push(app);
    app.connectMicroservice({ transport: Transport.IN_PROCESS, options: { name: 'orders-test' } });
    await app.startAllMicroservices();
    const orders = app.get(ClientsModule.token('ORDERS'));

    expect(await orders.send({ cmd: 'order.total' }, [1, 2, 3])).toBe(6);
    expect(await orders.send('order.audit', {})).toBe('audited');
  });

  test('without the override the real guard runs', async () => {
    const { bus } = await startInProcess(OrdersModule);
    const denied = await inProcessClient(bus)
      .send('order.audit', {})
      .toPromise()
      .catch((e: unknown) => e);

    expect((denied as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Forbidden resource',
    });
  });
});

describe('health and outbox', () => {
  test('microserviceCheck is up while a server listens on the bus', async () => {
    const { bus } = await startInProcess(OrdersModule);

    @Module({
      imports: [
        ClientsModule.register([
          { name: 'ORDERS', transport: Transport.IN_PROCESS, options: { name: bus } },
        ]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();
    const result = await app.get(HealthCheckService).check([
      microserviceCheck({ client: 'ORDERS' }),
      microserviceCheck({ transport: Transport.IN_PROCESS, options: { name: bus } }),
      microserviceCheck({
        name: 'gone',
        transport: Transport.IN_PROCESS,
        options: { name: 'nobody' },
      }),
    ]);

    expect(Object.keys(result.info ?? {}).sort()).toEqual(['microservice', 'microservice:ORDERS']);
    expect(Object.keys(result.error ?? {})).toEqual(['gone']);
  });

  test('microservicePublisher emits outbox messages over the bus', async () => {
    placed.length = 0;
    const { bus } = await startInProcess(OrdersModule);
    const sql = new SQL(':memory:');

    sqls.push(sql);
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'ORDERS', transport: Transport.IN_PROCESS, options: { name: bus } },
        ]),
        OutboxModule.forRoot({
          sql,
          logger: { debug() {}, warn() {}, error() {} },
          relay: { enabled: false },
          publishers: { orders: microservicePublisher({ client: 'ORDERS' }) },
        }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) => outbox.add(tx, { topic: 'order.placed', payload: { id: 9 } }));
    expect((await app.get(OutboxRelay).runOnce()).published).toBe(1);
    await until(() => placed.length === 1);
    expect(placed).toEqual([{ id: 9 }]);
  });

  test('createClient() works outside DI', async () => {
    const { bus } = await startInProcess(OrdersModule);
    const client = createClient({ transport: Transport.IN_PROCESS, options: { name: bus } });

    expect(await client.send({ cmd: 'order.total' }, [4])).toBe(4);
    await client.close();
  });
});
