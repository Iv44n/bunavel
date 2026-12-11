import { describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type RequestContext, type User } from 'bunavel';
import { Authenticator, AuthModule, Roles, type AuthModuleOptions } from 'bunavel/auth';

/** The x-user header carries the user's role string (Better Auth's admin plugin format). */
const fromHeader = (ctx: RequestContext): User | undefined => {
  const role = ctx.headers.get('x-role');

  return role === null ? undefined : ({ id: 'u1', email: 'u@x', role } as User);
};

@Controller('/admin')
class AdminController {
  @Get('/')
  @Roles('admin')
  index() {
    return 'admin';
  }

  @Get('/moderate')
  @Roles('admin', 'member')
  moderate() {
    return 'moderate';
  }

  @Get('/both')
  @Roles('admin')
  @Roles('member')
  both() {
    return 'both';
  }
}

async function create(options: Partial<AuthModuleOptions> = {}) {
  @Module({
    imports: [AuthModule.forRoot({ authenticate: fromHeader, ...options })],
    controllers: [AdminController],
  })
  class Root {}

  return Bunavel.create(Root);
}

const status = async (app: Awaited<ReturnType<typeof create>>, path: string, role?: string) =>
  (await app.handle(path, { headers: role === undefined ? {} : { 'x-role': role } })).status;

describe('@Roles', () => {
  test('401 without a user, 403 without the role, 200 with it', async () => {
    const app = await create();

    expect(await status(app, '/admin')).toBe(401);
    expect(await status(app, '/admin', 'member')).toBe(403);
    expect(await status(app, '/admin', 'admin')).toBe(200);
  });

  test('several roles in one decorator mean any of them', async () => {
    const app = await create();

    expect(await status(app, '/admin/moderate', 'member')).toBe(200);
    expect(await status(app, '/admin/moderate', 'guest')).toBe(403);
  });

  test("reads Better Auth's comma-separated user.role", async () => {
    const app = await create();

    expect(await status(app, '/admin', 'member, admin')).toBe(200);
    expect(await status(app, '/admin', 'administrator')).toBe(403); // whole names only
  });

  test('stacked @Roles() must all pass', async () => {
    const app = await create();

    expect(await status(app, '/admin/both', 'admin')).toBe(403);
    expect(await status(app, '/admin/both', 'admin,member')).toBe(200);
  });

  test('AuthModule roles() overrides where roles come from', async () => {
    const app = await create({ roles: () => ['admin'] });

    expect(await status(app, '/admin', 'guest')).toBe(200);
    const none = await create({ roles: () => null });

    expect(await status(none, '/admin', 'admin')).toBe(403);
  });

  test('a roles() method keeps its this', async () => {
    // e.g. options produced by a service in forRootAsync, whose method reads its own state.
    const options = {
      granted: ['admin'],
      roles(this: { granted: string[] }) {
        return this.granted;
      },
    };
    const app = await create(options as Partial<AuthModuleOptions>);

    expect(await status(app, '/admin', 'guest')).toBe(200);
  });

  test('a roles() result that is not an array denies (no substring matches)', async () => {
    const app = await create({ roles: () => 'nonadmin-viewer' as unknown as string[] });

    expect(await status(app, '/admin', 'x')).toBe(403);
  });

  test('an empty roles array falls back to role', async () => {
    const app = await create({
      authenticate: (ctx) =>
        ctx.headers.has('x-role')
          ? ({
              id: 'u1',
              email: 'u@x',
              role: ctx.headers.get('x-role'),
              roles: [],
            } as unknown as User)
          : undefined,
    });

    expect(await status(app, '/admin', 'admin')).toBe(200);
  });

  test('works with a custom Authenticator and no AuthModule', async () => {
    @Module({
      providers: [{ provide: Authenticator, useValue: { authenticate: fromHeader } }],
      controllers: [AdminController],
    })
    class Root {}
    const app = await Bunavel.create(Root);

    expect(await status(app, '/admin', 'admin')).toBe(200);
    expect(await status(app, '/admin', 'member')).toBe(403);
  });

  test('an async roles() is a clear error, and role may be an array', async () => {
    const asyncRoles = await create({
      roles: (async () => ['admin']) as unknown as () => string[],
    });

    expect(await status(asyncRoles, '/admin', 'x')).toBe(500);
    const arrayRole = await create({
      authenticate: (ctx) =>
        ctx.headers.has('x-role')
          ? ({ id: 'u1', email: 'u@x', role: [ctx.headers.get('x-role')] } as unknown as User)
          : undefined,
    });

    expect(await status(arrayRole, '/admin', 'admin')).toBe(200);
  });

  test('a user.roles array is read too', async () => {
    const app = await create({
      authenticate: (ctx) =>
        ctx.headers.has('x-role')
          ? ({ id: 'u1', email: 'u@x', roles: [ctx.headers.get('x-role')] } as unknown as User)
          : undefined,
    });

    expect(await status(app, '/admin', 'admin')).toBe(200);
    expect(await status(app, '/admin', 'member')).toBe(403);
  });
});
