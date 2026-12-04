// Baseline: hand-written Bun.serve with native routes. Nothing can beat this.
import {
  CreateUser,
  DomainError,
  Order,
  OrderQuery,
  PORT,
  PROJECTS,
  canViewProject,
  userFromAuthorization,
} from './schema';

const unauthorized = () =>
  Response.json({ statusCode: 401, message: 'Unauthorized' }, { status: 401 });
const versioned = { 'x-api-version': '1' };

Bun.serve({
  port: PORT,
  routes: {
    '/health': { GET: () => new Response('ok') },
    '/users/:id': { GET: (req) => Response.json({ id: req.params.id, name: 'Ada' }) },
    '/users': {
      POST: async (req) => {
        const r = CreateUser.safeParse(await req.json());
        if (!r.success) return Response.json({ issues: r.error.issues }, { status: 400 });
        return Response.json({ id: 1, ...r.data }, { status: 201 });
      },
    },
    '/me': {
      GET: (req) => {
        const user = userFromAuthorization(req.headers.get('authorization'));
        if (!user) return unauthorized();
        return Response.json(user, { headers: versioned });
      },
    },
    '/projects/:id': {
      GET: (req) => {
        const user = userFromAuthorization(req.headers.get('authorization'));
        if (!user) return unauthorized();
        const project = PROJECTS.get(req.params.id);
        if (!canViewProject(user, project))
          return Response.json({ statusCode: 403, message: 'Forbidden' }, { status: 403 });
        return Response.json(project, { headers: versioned });
      },
    },
    '/orders': {
      POST: async (req) => {
        const user = userFromAuthorization(req.headers.get('authorization'));
        if (!user) return unauthorized();
        const q = OrderQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
        if (!q.success) return Response.json({ issues: q.error.issues }, { status: 400 });
        const b = Order.safeParse(await req.json());
        if (!b.success) return Response.json({ issues: b.error.issues }, { status: 400 });
        return Response.json(
          { id: 1, dryRun: q.data.dryRun === 'true', ...b.data },
          {
            status: 201,
            headers: { ...versioned, 'set-cookie': 'last_order=1; Path=/; HttpOnly; SameSite=Lax' },
          },
        );
      },
    },
    '/boom': {
      GET: () => {
        try {
          throw new DomainError('sku-1 is out of stock');
        } catch (error) {
          if (error instanceof DomainError)
            return Response.json(
              { statusCode: 422, code: error.code, message: error.message },
              { status: 422 },
            );
          throw error;
        }
      },
    },
  },
  fetch: () => new Response('Not Found', { status: 404 }),
});
