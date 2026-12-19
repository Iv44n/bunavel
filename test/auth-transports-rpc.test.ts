// AuthGuard, @Roles, @Can, @HasPermission and the Gate on microservice handlers: credentials
// come from the message's headers (a bunavel client's `send(..., { headers })`, or the
// transport's own: NATS, Kafka, AMQP, MQTT 5 headers, gRPC metadata).
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module, UseGuards, inject } from 'bunavel';
import { AuthGuard, Can, Gate, Public, Roles } from 'bunavel/auth';
import { HasPermission } from 'bunavel/auth/better-auth';
import {
  MessagePattern,
  RpcException,
  type ClientProxy,
  type RpcContext,
} from 'bunavel/microservices';
import {
  FakeBetterAuthModule,
  JwtAuthModule,
  idOf,
  tokenFor,
  type Name,
} from './fixtures/auth-transports';
import {
  closeAll,
  inProcessClient,
  startInProcess,
  startTcp,
  tcpClient,
} from './fixtures/microservices-helpers';

afterEach(closeAll);

type Format = 'csv' | 'pdf';

@Controller()
@UseGuards(AuthGuard)
class Handlers {
  private readonly gate = inject(Gate);

  @MessagePattern('me')
  me(_data: unknown, _transport: unknown, ctx: RpcContext) {
    return idOf(ctx.user);
  }

  @Public()
  @MessagePattern('hello')
  hello(_data: unknown, _transport: unknown, ctx: RpcContext) {
    return `hello ${idOf(ctx.user) ?? 'stranger'}`;
  }

  @Roles('admin')
  @MessagePattern('admin')
  admin() {
    return 'admin only';
  }

  @Can('report.export', (ctx) => [(ctx as unknown as RpcContext<Format>).data])
  @MessagePattern('export')
  export() {
    return 'exported';
  }

  @MessagePattern('gate')
  async check(format: Format, _transport: unknown, ctx: RpcContext) {
    await this.gate.authorize(ctx, 'report.export', format);

    return {
      allows: await this.gate.allows(ctx, 'report.export', format),
      user: await this.gate.allows(ctx.user!, 'report.export', format),
    };
  }
}

@Controller()
class PermissionHandlers {
  @HasPermission({ project: ['delete'] })
  @MessagePattern('remove')
  remove(_data: unknown, _transport: unknown, ctx: RpcContext) {
    return `removed by ${idOf(ctx.user)}`;
  }
}

@Module({ imports: [JwtAuthModule], controllers: [Handlers] })
class JwtApp {}

@Module({ imports: [FakeBetterAuthModule], controllers: [PermissionHandlers] })
class BetterAuthApp {}

/** The reply, or the error the server sent. */
async function call(
  client: ClientProxy,
  pattern: string,
  data: unknown,
  headers?: Record<string, string>,
): Promise<unknown> {
  try {
    return await client.send(pattern, data, headers ? { headers } : undefined);
  } catch (error) {
    if (error instanceof RpcException) return { error: error.getError() };

    throw error;
  }
}

const bearer = async (name: Name) => ({
  authorization: `Bearer ${await tokenFor(name)}`,
});

const transports = {
  'in-process': async (root: typeof JwtApp) => inProcessClient((await startInProcess(root)).bus),
  tcp: async (root: typeof JwtApp) => tcpClient((await startTcp(root)).port),
};

for (const [name, start] of Object.entries(transports)) {
  describe(`microservices (${name}): the JWT authenticator`, () => {
    test('AuthGuard reads the bearer token from the message headers', async () => {
      const client = await start(JwtApp);

      expect(await call(client, 'me', null, await bearer('ada'))).toBe('ada');
    });

    test('a message without a token is refused with a 401', async () => {
      const client = await start(JwtApp);

      expect(await call(client, 'me', null)).toEqual({
        error: { status: 'error', statusCode: 401, message: 'Unauthorized' },
      });
    });

    test('a bad token is refused with the reason', async () => {
      const client = await start(JwtApp);
      const reply = await call(client, 'me', null, { authorization: 'Bearer nope' });

      expect(reply).toMatchObject({
        error: { status: 'error', statusCode: 401, error: 'invalid_token' },
      });
    });

    test('@Public() lets anonymous messages through and still resolves a user', async () => {
      const client = await start(JwtApp);

      expect(await call(client, 'hello', null)).toBe('hello stranger');
      expect(await call(client, 'hello', null, await bearer('bob'))).toBe('hello bob');
    });

    test('the token can come from a cookie header', async () => {
      const client = await start(JwtApp);
      const cookie = `token=${await tokenFor('bob')}`;

      expect(await call(client, 'me', null, { cookie })).toBe('bob');
    });

    test('@Roles: 403 for the wrong role', async () => {
      const client = await start(JwtApp);

      expect(await call(client, 'admin', null, await bearer('ada'))).toBe('admin only');
      expect(await call(client, 'admin', null, await bearer('bob'))).toEqual({
        error: { status: 'error', statusCode: 403, message: 'Missing role' },
      });
    });

    test('@Can: the ability gets the message user and the resolved arguments', async () => {
      const client = await start(JwtApp);

      expect(await call(client, 'export', 'csv', await bearer('bob'))).toBe('exported');
      expect(await call(client, 'export', 'pdf', await bearer('bob'))).toMatchObject({
        error: { statusCode: 403, message: 'Not allowed to report.export' },
      });
      expect(await call(client, 'export', 'pdf', await bearer('ada'))).toBe('exported');
    });

    test('Gate.authorize() and allows() take the RpcContext as the subject', async () => {
      const client = await start(JwtApp);

      expect(await call(client, 'gate', 'csv', await bearer('bob'))).toEqual({
        allows: true,
        user: true,
      });
      expect(await call(client, 'gate', 'pdf', await bearer('bob'))).toMatchObject({
        error: { statusCode: 403 },
      });
    });

    test('@HasPermission asks Better Auth with the message credentials', async () => {
      const client = await start(BetterAuthApp);

      expect(await call(client, 'remove', null, { authorization: 'Bearer ada' })).toBe(
        'removed by ada',
      );
      expect(await call(client, 'remove', null, { cookie: 'session=ada' })).toBe('removed by ada');
      expect(await call(client, 'remove', null, { authorization: 'Bearer bob' })).toEqual({
        error: { status: 'error', statusCode: 403, message: 'Missing permission' },
      });
      expect(await call(client, 'remove', null)).toEqual({
        error: { status: 'error', statusCode: 401, message: 'Unauthorized' },
      });
    });
  });
}
