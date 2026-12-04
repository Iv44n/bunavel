import { Elysia } from 'elysia';
import { CreateUser, PORT } from './schema';

new Elysia()
  .get('/health', () => 'ok')
  .get('/users/:id', ({ params }) => ({ id: params.id, name: 'Ada' }))
  .post('/users', ({ body, set }) => {
    set.status = 201;
    return { id: 1, ...body };
  }, { body: CreateUser })
  .listen(PORT);
