// skipIf must be synchronous: a promise (an async skipIf) is truthy, and taken as a verdict it
// would switch throttling off. It fails the request instead, as an invalid limit does.
import { describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Application } from 'bunavel';
import {
  MemoryThrottlerStorage,
  ThrottlerGuard,
  ThrottlerModule,
  minutes,
  type ThrottlerModuleOptions,
} from 'bunavel/throttler';

@Controller('/a')
class A {
  @Get('/')
  index() {
    return 'ok';
  }
}

async function makeApp(options: Omit<ThrottlerModuleOptions, 'storage'>): Promise<Application> {
  @Module({
    imports: [ThrottlerModule.forRoot({ ...options, storage: new MemoryThrottlerStorage() })],
    controllers: [A],
  })
  class M {}
  const app = await Bunavel.create(M);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => void errors.push(error);
  app.useGlobalGuards(ThrottlerGuard);

  return Object.assign(app, { errors });
}

const errorsOf = (app: Application) => (app as unknown as { errors: Error[] }).errors;

describe('skipIf returning a promise', () => {
  test('at module level: the request fails, it is never let through unthrottled', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      skipIf: (async () => false) as unknown as () => boolean,
    });

    expect((await app.handle('/a')).status).toBe(500);
    expect((await app.handle('/a')).status).toBe(500);
    expect(errorsOf(app)[0]!.message).toContain('Throttler options: skipIf must be synchronous');
  });

  test('at throttler level: the same, naming the throttler', async () => {
    const app = await makeApp({
      throttlers: [
        {
          name: 'burst',
          limit: 1,
          ttl: minutes(1),
          skipIf: (() => Promise.resolve(true)) as never,
        },
      ],
    });

    expect((await app.handle('/a')).status).toBe(500);
    expect(errorsOf(app)[0]!.message).toContain("Throttler 'burst': skipIf must be synchronous");
  });

  test('a synchronous skipIf still skips, and a false one still counts', async () => {
    const app = await makeApp({
      throttlers: [{ limit: 1, ttl: minutes(1) }],
      skipIf: (ctx) => ctx.headers.get('x-internal') === '1',
    });

    for (let i = 0; i < 3; i++) {
      expect((await app.handle('/a', { headers: { 'x-internal': '1' } })).status).toBe(200);
    }

    expect((await app.handle('/a')).status).toBe(200);
    expect((await app.handle('/a')).status).toBe(429);
  });
});
