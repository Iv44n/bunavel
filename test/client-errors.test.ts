// bunavel/client errors and headers: ClientError bodies and issues, the safe calls, and headers
// typed by a schema, on test/fixtures/client-app (see test/client.test.ts).
import { beforeEach, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import { ClientError, createClient, type HeadersInput } from 'bunavel/client';
import type { ApiRoutes } from './fixtures/client-app/src/api.routes';
import { AppModule } from './fixtures/client-app/src/app.module';
import { resetUsers } from './fixtures/client-app/src/users/users.controller';

const app = await Bunavel.create(AppModule);
const api = createClient<ApiRoutes>('http://local', { fetch: (req) => app.handle(req) });
const ada = {
  email: 'ada@x.dev',
  name: 'Ada',
  password: 'longenough',
  confirmPassword: 'longenough',
  birthday: '1815-12-10',
};

/** The ClientError a call rejects with. */
async function rejection(call: Promise<unknown>): Promise<ClientError> {
  const error = await call.then(
    () => undefined,
    (e: unknown) => e,
  );

  if (!(error instanceof ClientError))
    throw new Error(`expected a ClientError, got ${String(error)}`);

  return error;
}

beforeEach(resetUsers);

describe('errors', () => {
  test('a failed validation rejects with the issues', async () => {
    const error = await rejection(api.post('/users', { body: { ...ada, email: 'nope' } }));

    expect(error.status).toBe(400);
    expect(error.body).toMatchObject({ statusCode: 400, message: 'Validation failed' });
    expect(error.issues?.[0]).toMatchObject({ in: 'body', path: 'email' });
  });

  test('safe calls resolve with ok and data, or ok: false with the error body', async () => {
    const created = await api.safe.post('/users', { body: ada });

    expect(created.ok && created.data.email).toBe('ada@x.dev');

    const missing = await api.safe.get('/users/:id', { params: { id: 999 } });

    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.status).toBe(404);
    expect(!missing.ok && missing.error).toMatchObject({
      statusCode: 404,
      message: 'User 999 not found',
    });
  });

  test('a status the route declares comes with its body', async () => {
    const found = await api.safe.get('/misc/item/:id', { params: { id: 'a' } });

    expect(found).toMatchObject({ ok: true, data: { id: 'a' } });

    const missing = await api.safe.get('/misc/item/:id', { params: { id: 'b' } });

    if (missing.ok || missing.status !== 404) throw new Error('expected a 404');

    expect(missing.error).toEqual({ statusCode: 404, message: 'No such item', id: 'b' });
  });

  test('a JSON null error body has no issues', async () => {
    const client = createClient<ApiRoutes>('http://h', {
      fetch: async () => Response.json(null, { status: 500 }),
    });
    const error = await rejection(client.get('/misc/health'));

    expect(error.body).toBeNull();
    expect(error.issues).toBeUndefined();
  });

  test('a body that is not JSON comes through as text; issues is undefined', async () => {
    const client = createClient<ApiRoutes>('http://h', {
      fetch: async () => new Response('Bad Gateway', { status: 502 }),
    });
    const result = await client.safe.get('/misc/health');

    expect(result).toMatchObject({ ok: false, status: 502, error: 'Bad Gateway' });

    const error = await rejection(client.get('/misc/health'));

    expect(error.body).toBe('Bad Gateway');
    expect(error.issues).toBeUndefined();
  });
});

describe('headers', () => {
  test('a Map or pairs go to new Headers() as they are', async () => {
    const seen: (string | null)[] = [];
    const client = createClient<ApiRoutes>('http://h', {
      // Bun's HeadersInit type leaves Map out; new Headers() takes one, so the client must too.
      headers: new Map([['x-a', '1']]) as unknown as HeadersInput,
      fetch: async (req) => (
        seen.push(req.headers.get('x-a'), req.headers.get('x-b')),
        Response.json({})
      ),
    });

    await client.get('/misc/health', { headers: [['x-b', '2']] });
    expect(seen).toEqual(['1', '2']);
  });

  test("a schema's headers are sent; one it refuses comes back as an issue", async () => {
    expect(await api.get('/misc/tenant', { headers: { 'x-tenant': 'acme' } })).toEqual({
      tenant: 'acme',
    });

    const result = await api.safe.get('/misc/tenant');

    expect(!result.ok && result.error).toMatchObject({ issues: [{ in: 'headers' }] });
  });

  test('client headers count for a schema; undefined values are not sent', async () => {
    const client = createClient<ApiRoutes>('http://local', {
      headers: { 'x-tenant': 'globex', 'x-unset': undefined },
      fetch: async (req) => {
        expect(req.headers.has('x-unset')).toBe(false);

        return app.handle(req);
      },
    });

    expect(await client.get('/misc/tenant')).toEqual({ tenant: 'globex' });
  });
});
