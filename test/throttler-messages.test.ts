/**
 * ThrottlerGuard on microservice message handlers (no client address), and what counts: a
 * request validation then rejects.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, Post, UseGuards, type Application } from 'bunavel';
import { MessagePattern } from 'bunavel/microservices';
import { ThrottlerGuard, ThrottlerModule, seconds } from 'bunavel/throttler';
import { z } from 'zod';
import { closeAll, inProcessClient, startInProcess } from './fixtures/microservices-helpers';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  await closeAll();
});

const throttler = (trustProxy?: boolean) =>
  ThrottlerModule.forRoot({ throttlers: [{ ttl: seconds(10), limit: 2 }], trustProxy });

@Controller()
class Rpc {
  @MessagePattern('ping')
  @UseGuards(ThrottlerGuard)
  ping(): string {
    return 'pong';
  }
}

describe('ThrottlerGuard on microservice messages', () => {
  test('messages (no client address) share one bucket instead of failing', async () => {
    @Module({ imports: [throttler(true)], controllers: [Rpc] })
    class M {}
    const { bus, logs } = await startInProcess(M);
    const client = inProcessClient(bus);

    expect(await client.send('ping', {})).toBe('pong');
    expect(await client.send('ping', {})).toBe('pong');
    const third = await Promise.resolve(client.send('ping', {})).catch((e: unknown) => e);

    expect((third as Error).message).toBe('Too Many Requests');
    expect(logs.errors).toEqual([]);
  });
});

const Login = z.object({ email: z.email() });

@Controller('/auth')
class Auth {
  @Post('/login', { body: Login })
  @UseGuards(ThrottlerGuard)
  login(): string {
    return 'in';
  }
}

describe('what counts', () => {
  test('a request validation then rejects still counts (guards run before pipes)', async () => {
    @Module({ imports: [throttler()], controllers: [Auth] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const login = (email: string) =>
      app.handle(
        new Request('http://localhost/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        }),
      );

    expect((await login('nope')).status).toBe(400);
    expect((await login('nope')).status).toBe(400);
    expect((await login('ada@example.com')).status).toBe(429);
  });
});
