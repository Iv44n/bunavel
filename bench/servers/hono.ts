import { Hono, type Context } from 'hono';
import { getConnInfo, serveStatic } from 'hono/bun';
import { setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { requestId } from 'hono/request-id';
import { rateLimiter } from 'hono-rate-limiter';
import {
  CreateUser,
  DomainError,
  GROUP,
  Order,
  OrderQuery,
  PORT,
  PROJECTS,
  RATE_LIMIT,
  STATIC_DIR,
  ability,
  userFromAuthorization,
  type BenchUser,
} from './schema';

type Env = { Variables: { user: BenchUser } };
const auth = createMiddleware<Env>(async (c, next) => {
  const user = userFromAuthorization(c.req.header('authorization'));

  if (!user) return c.json({ statusCode: 401, message: 'Unauthorized' }, 401);

  c.set('user', user);
  await next();
});

/** Policy middleware: `can('project.view', (c) => [args])`, the ability resolved once per route. */
const can = (name: string, resolve: (c: Context<Env>) => unknown[]) => {
  const check = ability(name);

  return createMiddleware<Env>(async (c, next) => {
    if (!check(c.get('user'), ...resolve(c)))
      return c.json({ statusCode: 403, message: 'Forbidden' }, 403);

    await next();
  });
};

const version = createMiddleware(async (c, next) => {
  c.header('x-api-version', '1');
  await next();
});

const app = new Hono<Env>();

// Newer scenarios (one BENCH_GROUP per server process). Middleware before the routes, as Hono
// runs handlers in registration order.
if (GROUP === 'middleware') {
  app.use(async (c, next) => {
    c.header('x-global', '1');
    await next();
  });
  app.use('/mw', async (c, next) => {
    c.header('x-scoped', '1');
    await next();
  });
  app.get('/mw', (c) => c.json({ mw: true }));
}

if (GROUP === 'static')
  app.use(
    '/static/*',
    serveStatic({ root: STATIC_DIR, rewriteRequestPath: (path) => path.slice('/static'.length) }),
  );

if (GROUP === 'limit') {
  app.use(requestId()); // Hono's built-in: valid incoming id, else crypto.randomUUID()
  app.get(
    '/limited',
    rateLimiter<Env>({
      windowMs: RATE_LIMIT.windowMs,
      limit: RATE_LIMIT.limit,
      standardHeaders: 'draft-6',
      keyGenerator: (c) => getConnInfo(c).remote.address ?? '',
    }),
    (c) => c.json({ ok: true }),
  );
}

app
  .get('/health', (c) => c.text('ok'))
  .get('/users/:id', (c) => c.json({ id: c.req.param('id'), name: 'Ada' }))
  .post('/users', async (c) => {
    const r = CreateUser.safeParse(await c.req.json());

    if (!r.success) return c.json({ issues: r.error.issues }, 400);

    return c.json({ id: 1, ...r.data }, 201);
  })
  .get('/boom', () => {
    throw new DomainError('sku-1 is out of stock');
  })
  .get('/me', auth, version, (c) => c.json(c.get('user')))
  .get(
    '/projects/:id',
    auth,
    version,
    can('project.view', (c) => [PROJECTS.get(c.req.param('id')!)]),
    (c) => c.json(PROJECTS.get(c.req.param('id'))),
  )
  .post('/orders', auth, version, async (c) => {
    const q = OrderQuery.safeParse(c.req.query());

    if (!q.success) return c.json({ issues: q.error.issues }, 400);

    const b = Order.safeParse(await c.req.json());

    if (!b.success) return c.json({ issues: b.error.issues }, 400);

    setCookie(c, 'last_order', '1', { path: '/', httpOnly: true, sameSite: 'Lax' });

    return c.json({ id: 1, dryRun: q.data.dryRun === 'true', ...b.data }, 201);
  });

app.onError((error, c) => {
  if (error instanceof DomainError)
    return c.json({ statusCode: 422, code: error.code, message: error.message }, 422);

  return c.json({ statusCode: 500, message: 'Internal Server Error' }, 500);
});

Bun.serve({ port: PORT, fetch: app.fetch });
