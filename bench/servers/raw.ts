// Baseline: hand-written Bun.serve with native routes. Nothing can beat this.
import { CreateUser, PORT } from './schema';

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
  },
  fetch: () => new Response('Not Found', { status: 404 }),
});
