import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  Post,
  Test,
  UseGuards,
  inject,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import { WebSocketGateway } from 'bunavel/ws';
import { z } from 'zod';
import { listenLocal } from './fixtures/listen';

@Injectable()
class Users {
  find(id: string) {
    return { id, name: 'Ada' };
  }
}

class AdminGuard implements CanActivate {
  canActivate(ctx: Context) {
    if (ctx.headers.get('x-role') !== 'admin') throw new ForbiddenException('Admins only');

    return true;
  }
}

const CreateUser = z.object({ name: z.string().min(1) });

@Controller('/users')
class UsersController {
  private readonly users = inject(Users);

  @Get('/me')
  me() {
    return { route: 'me' };
  }

  @Get('/:id')
  show(ctx: Ctx<'/:id'>) {
    return this.users.find(ctx.params.id);
  }

  @Get('/:id/posts/:pid')
  post(ctx: Ctx<'/:id/posts/:pid'>) {
    return { route: 'post', ...ctx.params };
  }

  @Post('/', { body: CreateUser })
  create(ctx: Ctx<'/', { body: typeof CreateUser }>) {
    ctx.status(201);

    return { created: ctx.body.name };
  }

  @Post('/login')
  login(ctx: Ctx<'/login'>) {
    ctx.cookies.set('session', 'abc', { httpOnly: true });
    ctx.cookies.delete('legacy');

    return { ok: true };
  }

  @Delete('/:id')
  @UseGuards(AdminGuard)
  remove(ctx: Ctx<'/:id'>) {
    return { deleted: ctx.params.id };
  }
}

@Controller('/a')
class PrecedenceController {
  @Get('/:x/c')
  xc() {
    return 'a-x-c';
  }
  @Get('/b/:y')
  by() {
    return 'a-b-y';
  }
}

@Controller('/files')
class FilesController {
  @Get('/*')
  any() {
    return 'wild';
  }
}

@Controller('/echo')
class EchoController {
  @Get('/')
  echo(ctx: Ctx<'/'>) {
    return { query: ctx.query, session: ctx.cookies.get('session') ?? null };
  }
}

@WebSocketGateway('/ws')
class Gateway {}

@Module({
  providers: [Users, Gateway],
  controllers: [UsersController, PrecedenceController, FilesController, EchoController],
})
class AppModule {}

const json = { 'content-type': 'application/json' };

describe('app.handle()', () => {
  test('matches what Bun.serve answers for the same requests', async () => {
    const served = await Bunavel.create(AppModule);
    const server = await listenLocal(served, { reusePort: false });
    const inProcess = await Bunavel.create(AppModule);
    const cases: Array<[string, string, RequestInit?]> = [
      ['GET', '/users/me'],
      ['GET', '/users/42'],
      ['GET', '/users/a%20b'],
      ['GET', '/users/42/'],
      ['GET', '/users/'],
      ['GET', '/users/42/posts/7'],
      ['GET', '/a/b/c'],
      ['GET', '/files/x/y'],
      ['GET', '/files/'],
      ['GET', '/files'],
      ['GET', '/nope'],
      ['PUT', '/users/42'],
      ['DELETE', '/users/42'],
      ['DELETE', '/users/42', { headers: { 'x-role': 'admin' } }],
      ['DELETE', '/users/me', { headers: { 'x-role': 'admin' } }],
      ['POST', '/users/login'],
      ['POST', '/users', { body: JSON.stringify({ name: 'Grace' }), headers: json }],
      ['POST', '/users', { body: JSON.stringify({ name: '' }), headers: json }],
      ['GET', '/echo?q=1&tag=a&tag=b', { headers: { cookie: 'session=abc' } }],
    ];

    try {
      for (const [method, path, init] of cases) {
        const real = await fetch(new URL(path, server.url), { ...init, method });
        const mine = await inProcess.handle(path, { ...init, method });
        const shape = async (r: Response) => ({
          path,
          method,
          status: r.status,
          body: await r.text(),
          setCookie: r.headers.getSetCookie(),
        });

        expect(await shape(mine)).toEqual(await shape(real));
      }
    } finally {
      await served.close();
      await inProcess.close();
    }
  });

  test('a path starting with // is a path, not a host', async () => {
    const app = await Bunavel.create(AppModule);

    expect((await app.handle('//users/1')).status).toBe(404);
  });

  test('HEAD falls back to GET and has no body', async () => {
    const app = await Bunavel.create(AppModule);
    const res = await app.handle('/users/1', { method: 'HEAD' });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  test('accepts a Request object and runs lifecycle init lazily', async () => {
    let bootstrapped = 0;

    class Boot {
      onApplicationBootstrap() {
        bootstrapped++;
      }
    }
    @Module({ imports: [AppModule], providers: [Boot] })
    class Root {}
    const app = await Bunavel.create(Root);

    expect(bootstrapped).toBe(0);
    const res = await app.handle(new Request('http://example.test/users/9'));

    expect(await res.json()).toEqual({ id: '9', name: 'Ada' });
    await app.handle('/users/9');
    expect(bootstrapped).toBe(1);
  });

  test('WebSocket upgrade routes answer 426 in-process', async () => {
    const app = await Bunavel.create(AppModule);

    expect((await app.handle('/ws')).status).toBe(426);
  });

  test('works with Test.createTestingModule overrides, no port needed', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(Users)
      .useValue({ find: (id: string) => ({ id, name: 'Mock' }) })
      .compile();

    expect(await (await app.handle('/users/5')).json()).toEqual({ id: '5', name: 'Mock' });
  });

  test('ctx.ip() is undefined in-process', async () => {
    @Controller('/ip')
    class IpController {
      @Get('/')
      ip(ctx: Ctx<'/'>) {
        return { ip: ctx.ip() ?? null };
      }
    }
    @Module({ controllers: [IpController] })
    class M {}
    const app = await Bunavel.create(M);

    expect(await (await app.handle('/ip')).json()).toEqual({ ip: null });
  });
});
