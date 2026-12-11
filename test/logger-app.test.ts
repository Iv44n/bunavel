// LoggerModule in an app: request ids, per-call fields, access logs for requests, messages,
// jobs and CQRS handlers, onUnhandledError, and bunavel's packages logging through it.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Module,
  requestId,
  UseGuards,
  type Application,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import {
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  type ICommandHandler,
} from 'bunavel/cqrs';
import { EventEmitter, EventsModule, OnEvent } from 'bunavel/events';
import { InjectLogger, Logger, LoggerModule, type LoggerModuleOptions } from 'bunavel/logger';
import { captureLogs, testLoggerOptions, type LogCapture } from 'bunavel/logger/testing';
import { MessagePattern, Transport, ClientsModule, injectClient } from 'bunavel/microservices';
import { Interval, ScheduleModule } from 'bunavel/schedule';
import { request } from 'bunavel/testing';
import { until } from './fixtures/microservices-helpers';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

class Audit {
  @InjectLogger() readonly log!: Logger;
}

class Ping extends Command<string> {}
@CommandHandler(Ping)
class PingHandler implements ICommandHandler<Ping> {
  @InjectLogger('Ping') private readonly log!: Logger;
  execute() {
    this.log.info('pinged');

    return 'pong';
  }
}

class Authenticated implements CanActivate {
  @InjectLogger() private readonly log!: Logger;
  canActivate(ctx: Context) {
    ctx.user = { id: 'u1' } as never;
    this.log.assign({ userId: 'u1' });

    return true;
  }
}

@Controller('/users')
class Users {
  private readonly audit = inject(Audit);
  private readonly commands = inject(CommandBus);
  private readonly events = inject(EventEmitter);

  @Get('/:id')
  @UseGuards(Authenticated)
  async get(ctx: Ctx<'/:id'>) {
    this.audit.log.info('reading user', { id: ctx.params.id });
    await Bun.sleep(1);
    this.audit.log.info('after await');

    return { id: ctx.params.id, requestId: ctx.requestId };
  }

  @Get('/boom/now')
  boom() {
    throw new Error('kaboom at postgres://u:secretpw@db/x');
  }

  @Get('/cmd/ping')
  ping() {
    return this.commands.execute(new Ping());
  }

  @Get('/emit/bad')
  emit() {
    this.events.emit('bad.thing', {});

    return 'ok';
  }
}

class BadListener {
  @OnEvent('bad.thing')
  fail() {
    throw new Error('listener failed');
  }
}

@Controller('/health')
class Health {
  @Get('/live')
  live() {
    return 'ok';
  }
}

async function start(
  options: LoggerModuleOptions = {},
  extra: object[] = [],
  init = true,
): Promise<{ app: Application; logs: LogCapture }> {
  @Module({
    imports: [
      LoggerModule.forRoot(
        testLoggerOptions({ requestId: { trustIncoming: true, echo: true }, ...options }),
      ),
      CqrsModule.forRoot(),
      EventsModule.forRoot(),
      ...(extra as never[]),
    ],
    controllers: [Users, Health],
    providers: [Audit, PingHandler, BadListener],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const logs = captureLogs(app.get(Logger));

  if (init) await app.init();

  return { app, logs };
}

describe('request ids', () => {
  test('every line in a request carries its id, across awaits; the id is echoed', async () => {
    const { app, logs } = await start();
    const res = await app.handle('/users/7');
    const body = (await res.json()) as { requestId: string };

    expect(res.headers.get('x-request-id')).toBe(body.requestId);
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logs.find('reading user')?.fields).toMatchObject({ requestId: body.requestId, id: '7' });
    expect(logs.find('after await')?.fields.requestId).toBe(body.requestId);
  });

  test('a valid incoming id is honoured; an invalid one replaced; the requestId() middleware agrees', async () => {
    const { app, logs } = await start({}, [], false);

    app.use(requestId());
    const ok = await app.handle('/users/1', { headers: { 'x-request-id': 'abc-123' } });

    expect(((await ok.json()) as { requestId: string }).requestId).toBe('abc-123');
    expect(logs.find('reading user')?.fields.requestId).toBe('abc-123');
    const bad = await app.handle('/users/1', {
      headers: { 'x-request-id': 'has spaces "and quotes"' },
    });

    expect(bad.headers.get('x-request-id')).not.toContain(' ');
  });

  test('a custom header, untrusted incoming ids', async () => {
    const { app } = await start({
      requestId: {
        header: 'x-correlation-id',
        trustIncoming: false,
        echo: true,
        generate: () => 'gen-1',
      },
    });
    const res = await app.handle('/users/1', { headers: { 'x-correlation-id': 'client-chosen' } });

    expect(res.headers.get('x-correlation-id')).toBe('gen-1');
  });

  test('logger.assign() in a guard adds fields to the rest of the request', async () => {
    const { app, logs } = await start();

    await app.handle('/users/9');
    expect(logs.find('reading user')?.fields.userId).toBe('u1');
    expect(logs.find('GET /users/9')?.fields.userId).toBe('u1');
  });
});

describe('access logs', () => {
  test('method, path, route, status, duration, level by status; health skipped', async () => {
    const { app, logs } = await start({ accessLog: { http: { userAgent: true } } });

    await app.handle('/users/5', { headers: { 'user-agent': 'tests/1.0' } });
    await app.handle('/nope');
    await app.handle('/users/boom/now');
    await app.handle('/health/live');
    const ok = logs.find('GET /users/5 200')!;

    expect(ok.context).toBe('http');
    expect(ok.level).toBe('info');
    expect(ok.fields).toMatchObject({
      method: 'GET',
      path: '/users/5',
      route: '/users/:id',
      status: 200,
      userAgent: 'tests/1.0',
    });
    expect(typeof ok.fields.durationMs).toBe('number');
    expect(logs.find('GET /nope 404')?.level).toBe('warn');
    const failed = logs.find('GET /users/boom/now 500')!;

    expect(failed.level).toBe('error');
    expect(logs.find('/health/live')).toBeUndefined();
  });

  test('off', async () => {
    const { app, logs } = await start({ accessLog: false });

    await app.handle('/users/5');
    expect(logs.find('GET /users/5')).toBeUndefined();
  });
});

describe('errors and framework logs', () => {
  test('onUnhandledError goes through the logger, with the request id, redacted', async () => {
    const { app, logs } = await start();
    const res = await app.handle('/users/boom/now');
    const line = logs.find('Unhandled error in GET /users/boom/now')!;

    expect(line.context).toBe('bunavel:http');
    expect(line.level).toBe('error');
    expect(line.fields.requestId).toBe(res.headers.get('x-request-id')!);
    expect(JSON.stringify(line.err)).not.toContain('secretpw');
  });

  test("bunavel's packages log through LoggerModule (events here)", async () => {
    const { app, logs } = await start();

    await app.handle('/users/emit/bad');
    await until(() => logs.find(/bad\.thing/) !== undefined);
    const line = logs.find(/bad\.thing/)!;

    expect(line.context).toBe('bunavel:events');
    expect(line.err).toMatchObject({ message: 'listener failed' });
    expect(line.fields.requestId).toBeDefined();
  });
});

describe('other calls', () => {
  test('CQRS handlers inherit the request id; their access log is opt-in', async () => {
    const { app, logs } = await start({ accessLog: { cqrs: { level: 'info' } } });
    const res = await app.handle('/users/cmd/ping');
    const id = res.headers.get('x-request-id');

    expect(logs.find('pinged')?.fields.requestId).toBe(id!);
    expect(logs.find('Ping ok')?.context).toBe('cqrs');
  });

  test('scheduled runs get a request id of their own', async () => {
    class Ticker {
      @InjectLogger() private readonly log!: Logger;
      @Interval(10)
      tick() {
        this.log.info('tick');
      }
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Ticker] })
    class Sched {}
    const { logs } = await start({ accessLog: { schedule: { level: 'info' } } }, [Sched]);

    await until(() => logs.filter((r) => r.msg === 'tick').length >= 2);
    const [a, b] = logs.filter((r) => r.msg === 'tick');

    expect(a!.fields.requestId).toBeDefined();
    expect(a!.fields.requestId).not.toBe(b!.fields.requestId);
    expect(logs.find(/ok in/)?.context).toBe('schedule');
  });

  test('microservice messages: an access line, and handler lines carry an id', async () => {
    @Controller()
    class Math {
      @InjectLogger() private readonly log!: Logger;
      @MessagePattern('sum')
      sum(values: number[]) {
        this.log.info('summing');

        return values.reduce((a, b) => a + b, 0);
      }
    }
    @Controller('/calc')
    class Calc {
      private readonly math = injectClient('MATH');
      @Get('/')
      async run() {
        return { sum: await this.math.send<number>('sum', [1, 2]) };
      }
    }
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'MATH', transport: Transport.IN_PROCESS, options: { name: 'logger-math' } },
        ]),
      ],
      controllers: [Math, Calc],
    })
    class MathModule {}
    const { app, logs } = await start({}, [MathModule]);

    app.connectMicroservice({ transport: Transport.IN_PROCESS, options: { name: 'logger-math' } });
    await app.startAllMicroservices();
    await request(app).get('/calc').expect(200, { sum: 3 });
    const line = logs.find('IN_PROCESS sum ok')!;

    expect(line.context).toBe('rpc');
    expect(line.fields).toMatchObject({ transport: 'in_process', outcome: 'ok' });
    expect(logs.find('summing')?.fields.requestId).toBeDefined();
  });
});
