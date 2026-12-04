import { Elysia } from 'elysia';
import { CreateUser, DomainError, Order, OrderQuery, PORT, PROJECTS, canViewProject, userFromAuthorization } from './schema';

const secure = new Elysia()
  .resolve(({ headers }) => ({ user: userFromAuthorization(headers.authorization) }))
  .onBeforeHandle(({ user, set }) => {
    if (!user) {
      set.status = 401;
      return { statusCode: 401, message: 'Unauthorized' };
    }
    set.headers['x-api-version'] = '1';
  })
  .get('/me', ({ user }) => user)
  .get('/projects/:id', ({ user, params, set }) => {
    const project = PROJECTS.get(params.id);
    if (!canViewProject(user!, project)) {
      set.status = 403;
      return { statusCode: 403, message: 'Forbidden' };
    }
    return project;
  })
  .post(
    '/orders',
    ({ query, body, set, cookie }) => {
      cookie.last_order!.set({ value: '1', path: '/', httpOnly: true, sameSite: 'lax' });
      set.status = 201;
      return { id: 1, dryRun: query.dryRun === 'true', ...body };
    },
    { query: OrderQuery, body: Order },
  );

new Elysia()
  .error({ DomainError })
  .onError(({ error, set }) => {
    if (error instanceof DomainError) {
      set.status = 422;
      return { statusCode: 422, code: error.code, message: error.message };
    }
  })
  .get('/health', () => 'ok')
  .get('/users/:id', ({ params }) => ({ id: params.id, name: 'Ada' }))
  .post(
    '/users',
    ({ body, set }) => {
      set.status = 201;
      return { id: 1, ...body };
    },
    { body: CreateUser },
  )
  .get('/boom', () => {
    throw new DomainError('sku-1 is out of stock');
  })
  .use(secure)
  .listen(PORT);
