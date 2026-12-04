# bunavel

Prototype of a NestJS-style framework built directly on Bun primitives.

- **Routing:** every controller route compiles at boot to one flat function, handed to `Bun.serve({ routes })` so Bun's native router does the matching.
- **DI:** Nest-style modules (imports, exports, global, dynamic `forRoot`), with Angular-style `inject()`. No `reflect-metadata`, no `experimentalDecorators`; uses TC39 standard decorators.
- **Per request:** one `Context` allocation. Stages a route doesn't use don't exist in its compiled function. Fully synchronous routes allocate no Promises.
- **Validation:** Standard Schema, so zod, valibot or arktype work. `Ctx<'/users/:id', { body: typeof Schema }>` types the handler, and a mismatch is a compile error.
- **Guards, interceptors, filters:** guards, onion-style async interceptors (no RxJS), and exception filters with selection cached per error type. Also `SetMetadata`, lifecycle hooks, and `Test.createTestingModule().overrideProvider()`.

## Auth

`bunavel/auth` uses Nest's model for authentication (a guard sets `ctx.user`) and Laravel's model for authorization (a Gate with policies).

```ts
// Type ctx.user and the ability names once, app-wide.
declare module 'bunavel' {
  interface Register {
    user: typeof auth.$Infer.Session.user;
    policies: { post: PostPolicy };          // → 'post.update', 'post.delete', ...
  }
}

@Policy('post')
export class PostPolicy {
  private readonly posts = inject(PostsService);           // policies are providers
  before(user: User) { if (user.role === 'admin') return true; }
  update(user: User, post: Post) { return post.authorId === user.id; }
}

@Module({ imports: [BetterAuthModule.forRoot({ auth })], providers: [PostPolicy], ... })
class AppModule {}

app.useGlobalGuards(AuthGuard);                             // 401 unless @Public()

@Post('/:id')
async update(ctx: Ctx<'/:id'>) {
  const post = await this.posts.find(ctx.params.id);
  if (!post) throw new NotFoundException();
  await this.gate.authorize(ctx, 'post.update', post);      // typed: 403 if denied
}

@Get('/admin')
@Can('dashboard.view')                                      // route-level check
admin() {}
```

- **Better Auth.** `BetterAuthModule.forRoot({ auth })` from `bunavel/auth/better-auth` mounts Better Auth's handler at its `basePath` (default `/api/auth`) and resolves the session into `ctx.user`. `better-auth` is an optional peer dependency, and it runs on `bun:sqlite`.
- **Roles and permissions belong to Better Auth.** bunavel asks Better Auth instead of keeping a second copy of roles:

  ```ts
  // permissions.ts: declared once, exactly as in Better Auth's docs
  export const statement = { ...defaultStatements, project: ['create', 'update', 'delete'] } as const;
  export const ac = createAccessControl(statement);
  export const member = ac.newRole({ project: ['create'], ...memberAc.statements });
  // auth.ts: organization({ ac, roles: { owner, admin, member }, dynamicAccessControl: { enabled: true } }), admin()

  declare module 'bunavel' { interface Register { permissions: typeof statement; session: typeof auth.$Infer.Session.session } }

  @Module({ imports: [BetterAuthModule.forRoot({ auth })] })

  @Patch('/') @HasPermission({ project: ['update'] })        // member role(s) in the active org
  @Post('/:orgId') @HasPermission({ project: ['create'] }, { organizationId: (ctx) => ctx.params.orgId })
  @Get('/users') @HasAdminPermission({ user: ['list'] })     // admin plugin: app-wide user.role
  ```

  | Kind of role | Declared | Where it lives | Checked by |
  |---|---|---|---|
  | Static org roles | `ac.newRole(...)` in code | Your code; a member's role names are stored in the database | `@HasPermission` |
  | Dynamic org roles | At runtime: `POST /api/auth/organization/create-role` | `organizationRole` table, per organization | `@HasPermission` (same guard, nothing extra) |
  | App-wide roles | `admin({ ac, roles })` | `user.role` (comma-separated for several) | `@HasAdminPermission` |

  - **Checks always reach Better Auth.** Nothing is cached in bunavel, so a role change, a new dynamic role or a ban applies on the next request. One exception: if you enable Better Auth's `session.cookieCache`, org checks can see a role up to that cache's `maxAge` old. Admin checks always read fresh.
  - **Permission names are type-checked** against your `statement`, which Better Auth itself does not do.
  - **Resource rules stay in policies.** "Owner, or has `project:delete` in this org" lives in a policy that injects `BetterAuthPermissions` and calls `has(user, { project: ['delete'] })`.

- **Any other scheme.** For JWTs, API keys or anything else, pass `AuthModule.forRoot({ authenticate: (ctx) => user | null })`.
- **Mounting other handlers.** `app.mount(path, fetch)` (or a `@Mount()` provider) serves any fetch-style handler under a prefix, such as a Hono app or a webhook relay.

## Testing without a port

`app.handle()` sends a request through the same compiled handlers `listen()` serves, so guards, validation, interceptors, filters and 404s all behave identically. Routing follows Bun's rules: exact paths, then static over `:param` over `*`, and HEAD falls back to GET. A test checks this against a live `Bun.serve`. No port is opened and no supertest is needed.

```ts
const app = await Test.createTestingModule(AppModule).overrideProvider(Users).useValue(fakeUsers).compile();
const res = await app.handle('/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada' }) });
expect(res.status).toBe(201);
```

## Packages

| Package | What it is |
|---|---|
| `bunavel` | Umbrella: `import { Bunavel, Controller, inject } from 'bunavel'`, plus `bunavel/ws`, `bunavel/sql`, `bunavel/redis`, `bunavel/config`, `bunavel/schedule` |
| `@bunavel/core` | DI container, modules, metadata (zero dependencies) |
| `@bunavel/http` | Controllers, the `Bun.serve({ routes })` compiler, application lifecycle; `@bunavel/http/ws` for gateways |
| `@bunavel/sql` | `SqlModule` on `Bun.sql` (Postgres, MySQL, SQLite) |
| `@bunavel/redis` | `RedisModule` and `CacheModule` on `Bun.redis` |
| `@bunavel/config` | Typed config validated with Standard Schema |
| `@bunavel/schedule` | `@Cron`, `@Interval`, `@Timeout` on `Bun.cron` |

Every package depends only on `@bunavel/core`. The tests in `test/` import public package names only, so they double as a check that the exports work.

```bash
bun test            # behaviour + DI tests
bun run typecheck   # also enforces the @ts-expect-error handler-typing checks
bun run dev         # examples/basic
bun install && cd bench && bun install && bun run.ts   # raw Bun / bunavel / elysia / hono / nest+fastify
```

The bench uses `oha` if it's on PATH, and falls back to a built-in Bun client otherwise. Each server is a single Bun process, which is single-threaded. At around 100k req/s the server's core is saturated and `oha` is not. Runs vary by about ±10%, so read small differences as ties.
