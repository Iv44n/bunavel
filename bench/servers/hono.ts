import { Hono } from 'hono';
import { CreateUser, PORT } from './schema';

const app = new Hono()
  .get('/health', (c) => c.text('ok'))
  .get('/users/:id', (c) => c.json({ id: c.req.param('id'), name: 'Ada' }))
  .post('/users', async (c) => {
    const r = CreateUser.safeParse(await c.req.json());
    if (!r.success) return c.json({ issues: r.error.issues }, 400);
    return c.json({ id: 1, ...r.data }, 201);
  });

Bun.serve({ port: PORT, fetch: app.fetch });
