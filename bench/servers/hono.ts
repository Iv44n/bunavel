import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { CreateUser, DomainError, Order, OrderQuery, PORT, PROJECTS, canViewProject, userFromAuthorization, type BenchUser } from './schema';

type Env = { Variables: { user: BenchUser } };
const auth = createMiddleware<Env>(async (c, next) => {
  const user = userFromAuthorization(c.req.header('authorization'));
  if (!user) return c.json({ statusCode: 401, message: 'Unauthorized' }, 401);
  c.set('user', user);
  await next();
});
const version = createMiddleware(async (c, next) => {
  c.header('x-api-version', '1');
  await next();
});

const app = new Hono<Env>()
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
  .get('/projects/:id', auth, version, (c) => {
    const project = PROJECTS.get(c.req.param('id'));
    if (!canViewProject(c.get('user'), project)) return c.json({ statusCode: 403, message: 'Forbidden' }, 403);
    return c.json(project);
  })
  .post('/orders', auth, version, async (c) => {
    const q = OrderQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ issues: q.error.issues }, 400);
    const b = Order.safeParse(await c.req.json());
    if (!b.success) return c.json({ issues: b.error.issues }, 400);
    setCookie(c, 'last_order', '1', { path: '/', httpOnly: true, sameSite: 'Lax' });
    return c.json({ id: 1, dryRun: q.data.dryRun === 'true', ...b.data }, 201);
  });

app.onError((error, c) => {
  if (error instanceof DomainError) return c.json({ statusCode: 422, code: error.code, message: error.message }, 422);
  return c.json({ statusCode: 500, message: 'Internal Server Error' }, 500);
});

Bun.serve({ port: PORT, fetch: app.fetch });
