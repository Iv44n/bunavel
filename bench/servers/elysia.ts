import { Elysia, status } from 'elysia';
import {
  CreateUser,
  DomainError,
  Order,
  OrderQuery,
  PORT,
  PROJECTS,
  ability,
  userFromAuthorization,
  type BenchUser,
} from './schema';

const UNAUTHORIZED = { statusCode: 401, message: 'Unauthorized' };
const FORBIDDEN = { statusCode: 403, message: 'Forbidden' };

// Elysia's documented pattern for per-route auth/authorization: macros.
const secure = new Elysia()
  .macro('auth', {
    resolve({ headers, status: reply }) {
      const user = userFromAuthorization(headers.authorization);
      if (!user) return reply(401, UNAUTHORIZED);
      return { user };
    },
  })
  .macro({
    /** `can: ['project.view', (ctx) => [args]]`: the ability is resolved once, when the route is defined. */
    can([name, resolve]: [string, (ctx: { params: Record<string, string> }) => unknown[]]) {
      const check = ability(name);
      return {
        auth: true,
        // Elysia can't infer one macro's resolve (auth's `user`) inside another; see its macro docs.
        beforeHandle(ctx) {
          const { user, params } = ctx as unknown as {
            user: BenchUser;
            params: Record<string, string>;
          };
          if (!check(user, ...resolve({ params }))) return status(403, FORBIDDEN);
        },
      };
    },
  })
  // The "interceptor": a version header on every secured route.
  .onBeforeHandle(({ set }) => {
    set.headers['x-api-version'] = '1';
  })
  .get('/me', ({ user }) => user, { auth: true })
  .get('/projects/:id', ({ params }) => PROJECTS.get(params.id), {
    can: [
      'project.view',
      ({ params }: { params: Record<string, string> }) => [PROJECTS.get(params.id!)],
    ],
  })
  .post(
    '/orders',
    ({ query, body, set, cookie }) => {
      cookie.last_order!.set({ value: '1', path: '/', httpOnly: true, sameSite: 'lax' });
      set.status = 201;
      return { id: 1, dryRun: query.dryRun === 'true', ...body };
    },
    { auth: true, query: OrderQuery, body: Order },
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
