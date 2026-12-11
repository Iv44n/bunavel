// Baseline: hand-written Bun.serve with native routes. Nothing can beat this.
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
  canViewProject,
  requestIdFor,
  userFromAuthorization,
} from './schema';

const unauthorized = () =>
  Response.json({ statusCode: 401, message: 'Unauthorized' }, { status: 401 });
const versioned = { 'x-api-version': '1' };
const notFound = () => new Response('Not Found', { status: 404 });

// Newer scenarios, inlined as everything else here: middleware headers written literally, a
// fixed-window counter per IP, and Bun.file() behind a '..' check (no ETag, no symlink checks).
const windows = new Map<string, { count: number; reset: number }>();
const groupRoutes: Record<string, Bun.Serve.Routes<undefined, string>> = {
  middleware: {
    '/mw': {
      GET: () => Response.json({ mw: true }, { headers: { 'x-global': '1', 'x-scoped': '1' } }),
    },
  },
  static: {
    '/static/*': {
      GET: async (req) => {
        const rel = new URL(req.url).pathname.slice('/static/'.length);

        if (rel.includes('..')) return notFound();

        const file = Bun.file(`${STATIC_DIR}/${rel}`);

        return (await file.exists()) ? new Response(file) : notFound();
      },
    },
  },
  limit: {
    '/limited': {
      GET: (req, server) => {
        const id = requestIdFor(req.headers.get('x-request-id'));
        const ip = server.requestIP(req)?.address ?? '';
        const now = Date.now();
        let w = windows.get(ip);

        if (!w || w.reset <= now)
          windows.set(ip, (w = { count: 0, reset: now + RATE_LIMIT.windowMs }));

        if (++w.count > RATE_LIMIT.limit)
          return Response.json(
            { statusCode: 429 },
            { status: 429, headers: { 'x-request-id': id } },
          );

        return Response.json(
          { ok: true },
          {
            headers: {
              'x-request-id': id,
              'ratelimit-limit': String(RATE_LIMIT.limit),
              'ratelimit-remaining': String(RATE_LIMIT.limit - w.count),
              'ratelimit-reset': String(Math.ceil((w.reset - now) / 1000)),
            },
          },
        );
      },
    },
  },
};

Bun.serve({
  port: PORT,
  routes: {
    ...groupRoutes[GROUP],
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
