import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Delete,
  Get,
  Injectable,
  InjectionToken,
  Module,
  Patch,
  Post,
  inject,
  type Application,
  type Ctx,
  type User,
} from 'bunavel';
import { AuthGuard, Gate, Policy } from 'bunavel/auth';
import {
  BETTER_AUTH,
  BetterAuthModule,
  BetterAuthPermissions,
  HasAdminPermission,
  HasPermission,
  currentSession,
} from 'bunavel/auth/better-auth';
import { createAuth, type TestAuth } from './fixtures/better-auth';

type Project = { id: string; ownerId: string };

/** Resource rule + Better Auth role in one policy: owners may delete, so may anyone whose org role grants project:delete. */
@Policy('project')
export class ProjectPolicy {
  private readonly permissions = inject(BetterAuthPermissions);
  async remove(user: User, project: Project) {
    return (
      project.ownerId === user.id || (await this.permissions.has(user, { project: ['delete'] }))
    );
  }
}

@Controller('/projects')
class ProjectsController {
  private readonly gate = inject(Gate);
  private readonly perms = inject(BetterAuthPermissions);

  @Post('/')
  @HasPermission({ project: ['create'] })
  create() {
    return 'created';
  }

  @Patch('/')
  @HasPermission({ project: ['update'] })
  update() {
    return 'updated';
  }

  @Post('/in/:orgId')
  @HasPermission(
    { project: ['create'] },
    { organizationId: (ctx) => (ctx.params as { orgId: string }).orgId },
  )
  createIn() {
    return 'created-in';
  }

  @Post('/scoped')
  @HasPermission(
    { project: ['delete'] },
    { organizationId: (ctx) => (ctx.query as { org?: string }).org ?? '' },
  )
  scoped() {
    return 'scoped';
  }

  @Get('/probe')
  async probe(ctx: Ctx<'/probe'>) {
    const perms = this.perms;

    return {
      active: await perms.has(ctx, { project: ['delete'] }),
      empty: await perms.has(ctx, { project: ['delete'] }, { organizationId: '' }),
    };
  }

  @Get('/malformed')
  async malformed(ctx: Ctx<'/malformed'>) {
    return (this.perms.has as (c: unknown, p: unknown) => Promise<boolean>)(ctx, {
      project: 'delete',
    });
  }

  @Delete('/:ownerId')
  async remove(ctx: Ctx<'/:ownerId'>) {
    await this.gate.authorize(ctx, 'project.remove', { id: 'p1', ownerId: ctx.params.ownerId });

    return 'removed';
  }

  @Get('/session')
  session(ctx: Ctx<'/session'>) {
    // Typed from Register.session: the organization and admin plugins' fields.
    const session = currentSession(ctx);

    return {
      activeOrganizationId: session?.activeOrganizationId ?? null,
      impersonatedBy: session?.impersonatedBy ?? null,
    };
  }
}

@Controller('/admin')
class AdminController {
  @Get('/users')
  @HasAdminPermission({ user: ['list'] })
  users() {
    return 'users';
  }
}

type Who = { id: string; cookie: string };

async function setup() {
  const auth = await createAuth();

  @Module({
    imports: [BetterAuthModule.forRoot({ auth })],
    providers: [ProjectPolicy],
    controllers: [ProjectsController, AdminController],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  app.useGlobalGuards(AuthGuard);

  const signUp = async (email: string): Promise<Who> => {
    const res = await app.handle('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'password123', name: email }),
    });
    const { user } = (await res.json()) as { user: { id: string } };

    return { id: user.id, cookie: cookieOf(res) };
  };

  const ada = await signUp('ada@x.io'); // creates the org → owner, and it becomes her active org
  const bob = await signUp('bob@x.io'); // added as a plain member
  const org = (await auth.api.createOrganization({
    headers: headersOf(ada),
    body: { name: 'Acme', slug: 'acme' },
  }))!;

  await auth.api.addMember({ body: { organizationId: org.id, userId: bob.id, role: 'member' } });

  return { auth, app, ada, bob, org };
}

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
const headersOf = (who: Who) => new Headers({ cookie: who.cookie });
const call = (app: Application, path: string, method: string, who?: Who) =>
  app.handle(path, { method, headers: who ? { cookie: who.cookie } : {} }).then((r) => r.status);

describe('Better Auth roles: static access control', () => {
  test('org permissions come from the member role in the active organization', async () => {
    const { app, ada, bob, org, auth } = await setup();

    expect(await call(app, '/projects', 'POST')).toBe(401);
    expect(await call(app, '/projects', 'PATCH', ada)).toBe(200); // owner
    // Bob is a member but has no active organization yet: denied, not an error.
    expect(await call(app, '/projects', 'POST', bob)).toBe(403);
    await auth.api.setActiveOrganization({
      headers: headersOf(bob),
      body: { organizationId: org.id },
    });
    expect(await call(app, '/projects', 'POST', bob)).toBe(200); // member: project:create
    expect(await call(app, '/projects', 'PATCH', bob)).toBe(403); // member: no project:update
  });

  test('an empty explicit organization denies instead of falling back to the active one', async () => {
    const { app, ada, org } = await setup();

    // Ada owns her active org, so a fallback to it would wrongly allow.
    expect(await call(app, '/projects/scoped', 'POST', ada)).toBe(403);
    expect(await call(app, `/projects/scoped?org=${org.id}`, 'POST', ada)).toBe(200);
    const res = await app.handle('/projects/probe', { headers: { cookie: ada.cookie } });

    expect(await res.json()).toEqual({ active: true, empty: false });
  });

  test('an explicit organization from the request is checked for membership', async () => {
    const { app, ada, bob, org } = await setup();

    expect(await call(app, `/projects/in/${org.id}`, 'POST', bob)).toBe(200);
    expect(await call(app, '/projects/in/someone-elses-org', 'POST', ada)).toBe(403);
  });

  test('role changes apply on the next request', async () => {
    const { app, auth, ada, bob, org } = await setup();

    await auth.api.setActiveOrganization({
      headers: headersOf(bob),
      body: { organizationId: org.id },
    });
    expect(await call(app, '/projects', 'PATCH', bob)).toBe(403);
    const full = await auth.api.getFullOrganization({
      headers: headersOf(ada),
      query: { organizationId: org.id },
    });
    const memberId = full!.members.find((m) => m.userId === bob.id)!.id;

    await auth.api.updateMemberRole({
      headers: headersOf(ada),
      body: { organizationId: org.id, memberId, role: 'admin' },
    });
    expect(await call(app, '/projects', 'PATCH', bob)).toBe(200);
  });
});

describe('Better Auth roles: error mapping', () => {
  test('a malformed permissions body surfaces as a 500, not a silent 403', async () => {
    const { app, ada } = await setup();
    const original = console.error;

    console.error = () => {};

    try {
      // { project: 'delete' } (a string, not an array) fails Better Auth's body validation.
      expect(await call(app, '/projects/malformed', 'GET', ada)).toBe(500);
    } finally {
      console.error = original;
    }
  });
});

describe('Better Auth roles: dynamic access control', () => {
  test('a role created at runtime through the mounted API grants its permissions', async () => {
    const { app, auth, ada, bob, org } = await setup();

    await auth.api.setActiveOrganization({
      headers: headersOf(bob),
      body: { organizationId: org.id },
    });

    // The org owner defines a new role over HTTP, exactly as a dashboard would.
    const created = await app.handle('/api/auth/organization/create-role', {
      method: 'POST',
      headers: { cookie: ada.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationId: org.id,
        role: 'editor',
        permission: { project: ['update'] },
      }),
    });

    expect(created.status).toBe(200);

    const full = await auth.api.getFullOrganization({
      headers: headersOf(ada),
      query: { organizationId: org.id },
    });
    const memberId = full!.members.find((m) => m.userId === bob.id)!.id;

    await auth.api.updateMemberRole({
      headers: headersOf(ada),
      body: { organizationId: org.id, memberId, role: 'editor' },
    });
    expect(await call(app, '/projects', 'PATCH', bob)).toBe(200); // from the dynamic role
    expect(await call(app, '/projects', 'POST', bob)).toBe(403); // editor only has project:update

    // Editing the role's permissions takes effect immediately.
    const updated = await app.handle('/api/auth/organization/update-role', {
      method: 'POST',
      headers: { cookie: ada.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationId: org.id,
        roleName: 'editor',
        data: { permission: { project: ['update', 'create'] } },
      }),
    });

    expect(updated.status).toBe(200);
    expect(await call(app, '/projects', 'POST', bob)).toBe(200);
  });
});

describe('Better Auth roles: admin plugin', () => {
  test('app-wide permissions follow user.role, and a promotion applies at once', async () => {
    const { app, auth, ada } = await setup();

    expect(await call(app, '/admin/users', 'GET', ada)).toBe(403);
    const context = await auth.$context;

    await context.internalAdapter.updateUser(ada.id, { role: 'admin' });
    expect(await call(app, '/admin/users', 'GET', ada)).toBe(200);
  });

  test('banned users lose their sessions', async () => {
    const { app, auth, ada, bob } = await setup();
    const context = await auth.$context;

    await context.internalAdapter.updateUser(ada.id, { role: 'admin' });
    await auth.api.banUser({ headers: headersOf(ada), body: { userId: bob.id } });
    expect(await call(app, '/projects', 'POST', bob)).toBe(401);
  });
});

describe('Better Auth roles: policies and sessions', () => {
  test('a policy combines ownership with an org permission', async () => {
    const { app, auth, ada, bob, org } = await setup();

    await auth.api.setActiveOrganization({
      headers: headersOf(bob),
      body: { organizationId: org.id },
    });
    expect(await call(app, `/projects/${bob.id}`, 'DELETE', bob)).toBe(200); // owns it
    expect(await call(app, `/projects/${ada.id}`, 'DELETE', bob)).toBe(403); // member, not owner
    expect(await call(app, `/projects/${bob.id}`, 'DELETE', ada)).toBe(200); // org owner role: project:delete
  });

  test('currentSession exposes the active organization', async () => {
    const { app, ada, org } = await setup();
    const res = await app.handle('/projects/session', { headers: { cookie: ada.cookie } });

    expect(await res.json()).toEqual({ activeOrganizationId: org.id, impersonatedBy: null });
  });

  test('BetterAuthPermissions refuses a plain object it cannot tie to a request', async () => {
    const { app } = await setup();

    await expect(
      app.get(BetterAuthPermissions).has({ id: 'x', email: 'x' }, { project: ['create'] }),
    ).rejects.toThrow(/pass the request ctx/);
  });

  test('forRootAsync resolves the instance from DI and exposes BETTER_AUTH', async () => {
    const auth = await createAuth();
    const AUTH = new InjectionToken<TestAuth>('AUTH');

    @Injectable()
    class Holder {
      readonly auth = inject(BETTER_AUTH);
    }
    @Module({ providers: [{ provide: AUTH, useValue: auth }], exports: [AUTH] })
    class Config {}
    @Module({
      imports: [
        BetterAuthModule.forRootAsync({
          imports: [Config],
          inject: [AUTH],
          useFactory: (a: TestAuth) => a,
        }),
      ],
      providers: [Holder],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect(app.get(Holder).auth).toBe(auth);
    expect((await app.handle('/api/auth/ok')).status).toBe(200);
  });
});

// ---------- compile-time checks ----------
class TypeChecks {
  // @ts-expect-error 'explode' is not a project action in the statement
  @HasPermission({ project: ['explode'] })
  a() {}
  // @ts-expect-error 'invoice' is not a resource in the statement
  @HasPermission({ invoice: ['create'] })
  b() {}
  // @ts-expect-error admin statements are separate from org statements
  @HasAdminPermission({ project: ['create'] })
  c() {}
  @HasAdminPermission({ user: ['ban'] })
  d() {}
}
void TypeChecks;
