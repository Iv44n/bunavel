// LoggerModule's speed-minded defaults: an HTTP request's incoming id isn't read and its id
// isn't echoed unless asked; ids are UUIDv7s, unique and ordered; the access line's path is
// rebuilt from the route and its params.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Injectable, Module, type Application } from 'bunavel';
import { InjectLogger, Logger, LoggerModule, type LoggerModuleOptions } from 'bunavel/logger';
import { captureLogs, createTestLogger, testLoggerOptions } from 'bunavel/logger/testing';
import { Test } from 'bunavel/testing';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

@Controller('/files')
class Files {
  @Get('/:name')
  get() {
    return 'ok';
  }
}

async function start(options: LoggerModuleOptions = {}) {
  @Module({ imports: [LoggerModule.forRoot(testLoggerOptions(options))], controllers: [Files] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return { app, logs: captureLogs(app.get(Logger)) };
}

class Audit {
  @InjectLogger() readonly log!: Logger;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('defaults', () => {
  test("an HTTP request's incoming id is not trusted, nor its id echoed", async () => {
    const { app, logs } = await start();
    const res = await app.handle('/files/a', { headers: { 'x-request-id': 'from-client' } });

    expect(res.headers.get('x-request-id')).toBeNull();
    const id = logs.find('GET /files/a 200')!.fields.requestId as string;

    expect(id).toMatch(UUID_V7);
  });

  test('ids are unique and time-ordered', async () => {
    const { app, logs } = await start();

    for (let i = 0; i < 300; i++) await app.handle(`/files/f${i}`);

    const ids = logs.filter(/^GET \/files/).map((r) => r.fields.requestId as string);

    expect(new Set(ids).size).toBe(300);
    expect([...ids].sort()).toEqual(ids);

    for (const id of ids) expect(id).toMatch(UUID_V7);
  });

  test('the path comes from the route and its params, encoded where a path needs it', async () => {
    const { app, logs } = await start();

    await app.handle('/files/a%20b%2Fc?x=1');
    await app.handle('/files/plain@v1');
    expect(logs.find(/a%20b%2Fc/)?.fields).toMatchObject({
      path: '/files/a%20b%2Fc',
      route: '/files/:name',
    });
    expect(logs.find(/plain@v1/)?.fields.path).toBe('/files/plain@v1');
  });
});

describe('forRootAsync and the default logger', () => {
  test('options from a factory', async () => {
    @Module({
      imports: [
        LoggerModule.forRootAsync({
          useFactory: async () => testLoggerOptions({ level: 'error' }),
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    expect(app.get(Logger).level).toBe('error');
  });

  test('@InjectLogger without LoggerModule falls back to a default logger', async () => {
    @Module({ providers: [Audit] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const log = app.get(Audit).log;

    expect(log).toBeInstanceOf(Logger);
    expect(log.context).toBe('Audit');
  });

  test('a test logger put in place with overrideProvider() captures onModuleInit logs too', async () => {
    @Injectable()
    class Warmup {
      @InjectLogger() private readonly log!: Logger;

      onModuleInit() {
        this.log.info('warming up');
      }
    }

    @Module({ imports: [LoggerModule.forRoot(testLoggerOptions())], providers: [Warmup] })
    class M {}

    // captureLogs() after compile() starts too late: onModuleInit has already run.
    const late = await Test.createTestingModule(M).compile();

    expect(captureLogs(late.get(Logger)).find('warming up')).toBeUndefined();
    await late.close();

    const { logger, logs } = createTestLogger();
    const app = await Test.createTestingModule(M)
      .overrideProvider(Logger)
      .useValue(logger)
      .compile();

    apps.push(app);
    expect(logs.find('warming up')?.context).toBe('Warmup');
  });
});
